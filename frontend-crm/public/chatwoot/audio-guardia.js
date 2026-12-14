/*
 * CHATWOOT-UI · AUDIO: la nota de voz que graba la asesora en la caja de respuesta de Chatwoot. Lo carga
 * `cargador.js`, el único script en `DASHBOARD_SCRIPTS`. Sin fork de Chatwoot.
 *
 * «revisa bien lo de los audios… cuando se dejen de grabar de una vez queden listos para
 * enviar… mejorar esa calidad, porque no escuché el audio que grabé». Diagnóstico (otro agente, solo lectura): el audio
 * mudo (mensaje 5644) era silencio digital desde el micrófono del PC (−91 dB, 122 paquetes Opus idénticos de 8 bytes);
 * Chatwoot solo cambia el contenedor de WebM a OGG; mientras se graba, «Enviar» está desactivado y el audio solo queda
 * listo tras pulsar ⏹ (ReplyBottomPanel.vue:325-331 → ReplyBox.vue:1079 `stopRecording()`, `onFinishRecorder`
 * 1102-1107); el micrófono tachado BORRA la grabación (ReplyBox.vue:1313-1324).
 *
 * Qué hace:
 *  (c) Envuelve `navigator.mediaDevices.getUserMedia`: en una petición SOLO de audio pide mono (`channelCount: 1`) con
 *      el dispositivo que se pidió (`deviceId` se respeta) y deja activos `echoCancellation`, `noiseSuppression` y
 *      `autoGainControl` (si quien pide ya dijo otra cosa, manda lo suyo). Si el dispositivo no acepta eso, se pide
 *      otra vez tal cual lo pidió Chatwoot.
 *  (a) Mide el sonido de esa grabación con un AnalyserNode (en paralelo: no toca lo que se graba). Al detenerla, si el
 *      pico fue cero o casi cero (por debajo de −70 dBFS, ESTIMACIÓN: el audio mudo medido estaba en −91 dB y una voz
 *      está decenas de dB por encima), avisa «El micrófono no está captando sonido; revisa el micrófono del PC» y no deja
 *      enviar ESE audio (ni con «Enviar» ni con Enter). Al borrarlo (micrófono tachado) o grabar otro, el bloqueo se va.
 * AUDIO-MIC: su audio salía mudo porque Chrome tenía elegido «Microsoft Teams
 *      Audio Device (Virtual)», que solo transmite durante una llamada de Teams. Si la pista medida tiene nombre
 *      (`track.label`), el aviso lo dice entre « » y, en este orden: que ese audio no se envía y se borra con el
 *      micrófono tachado; que se toque el ícono a la izquierda de la dirección → Micrófono (en Chrome abre un panel con
 *      un desplegable de dispositivos: captura del equipo, Chrome en Mac), se elija otro y se vuelva a grabar; y que,
 *      si sigue igual, se recargue la página. Si el nombre parece de un micrófono virtual de otra aplicación
 *      (MIC_VIRTUAL: «virtual» como palabra, Teams Audio, Zoom Audio Device, BlackHole, Loopback, Soundflower), lo dice
 *      con «parece». Nunca el `deviceId`: solo el nombre visible, sin caracteres de control ni de dirección (bidi) y
 *      recortado sin partir emojis. Sin nombre, el texto de siempre.
 *  (b) Si se pulsa «Enviar» (o Ctrl/⌘+Enter) mientras se graba: detiene la grabación (⏹), espera a que el audio quede
 *      adjunto y lo envía. Sin esto, «Enviar» está desactivado y no hace nada, salvo que el borrador tenga texto: entonces
 *      Chatwoot enviaría SOLO el texto y tiraría la grabación (ReplyBox.vue `isReplyButtonDisabled` :311-318,
 *      `clearMessage` → `resetAudioRecorderInput` :1313-1324). Si el audio salió mudo, no lo envía y avisa.
 *  Y justo al detener: Chatwoot activa «Enviar» (`hasRecordedAudio`) antes de que el audio esté adjunto (lo lee con un
 *  FileReader, `attachFile` :1131-1145): un «Enviar» en ese momento se aplaza ESPERA_TRAS_PARAR_MS y sale con el audio.
 * (d) AUDIO: en producción (b) no servía porque «Enviar» NO SE VEÍA mientras se graba. Al grabar, Chatwoot
 *      añade el ⏹ con el contador y, con «IA encendida» y «La IA continúa» (botones-ia.js), la fila no cabe: «Enviar»
 *      quedaba fuera de la caja (0 px a la vista a 1366×768, 1440×900 y 1920×1080 al 125 %, con el panel «Contacto»
 *      abierto; e2e/chatwoot-audio/enviar-grabando.mjs) y la capa transparente caía encima de otra cosa. Con el panel
 *      abierto tampoco se veía SIN grabar (0 px a 1366×768 y a 1920×1080 al 125 %): el texto solo salía con Enter.
 *      Ahora una hoja de estilo (solo CSS con `:has()`, sin tocar clases de Chatwoot) hace que, SIEMPRE que la fila no
 *      quepa, los botones de la izquierda pasen a otra línea y «Enviar» se quede arriba a la derecha; solo mientras se
 *      graba, «Enviar» no tiene aspecto de desactivado. La capa solo cubre la parte de «Enviar» que se ve dentro de la
 *      caja (si no se ve nada, no hay capa). Si la caja es tan estrecha que «Enviar» no cabe ni junto a un botón (medido
 *      en producción a 1024×768 con el panel abierto y el menú de 200 px: caja de 147 px), «Enviar» baja a su propia
 *      línea, a la derecha. Los 147 px valen para «Enviar» (124 px): en nota privada el botón es «Añadir nota», mide
 * 159 px y necesita una caja de 173 px para verse entero (medido por la auditoría). Con una columna de
 *      conversación más estrecha que el botón (menú de 320 px a 1024: caja de 27 px) no hay arreglo dentro de la caja.
 *
 * Falla de forma segura: si no hay `mediaDevices`, AudioContext o el DOM no es el esperado (ReplyBottomPanel.vue:
 * `.left-wrap` con `.i-ph-microphone-slash` y el ⏹ `.i-ph-stop`; `.right-wrap` con `button[type="submit"]`), no hace
 * nada y el grabador nativo sigue como hoy. Nunca bloquea un audio que no pudo medir (contexto de audio suspendido,
 * sin muestras): solo uno medido y mudo. Las pruebas: frontend-crm/src/app/chatwoot-botones/audio-guardia.spec.ts.
 */
(function () {
  'use strict';
  if (window.__negocioAudioGuardia) return;
  var md = navigator.mediaDevices;
  if (!md || typeof md.getUserMedia !== 'function') return;

  var ID_AVISO = 'negocio-audio-aviso';
  var ID_ENVIAR = 'negocio-audio-enviar';
  var ID_ESTILO = 'negocio-audio-estilo';
  /** (d) La fila de botones de la caja de respuesta (ReplyBottomPanel.vue) y esa fila mientras graba (⏹). */
  var FILA = '.reply-box div:has(> .left-wrap):has(> .right-wrap)';
  var FILA_GRABANDO = '.reply-box div:has(> .left-wrap .i-ph-stop):has(> .right-wrap)';
  var ESTILO =
    // Siempre (no solo al grabar): los botones de la izquierda ocupan lo que quede y pasan a otra línea si no caben;
    // «Enviar» no se encoge y se queda arriba a la derecha. Sin margen añadido: si la fila cabe, nada se mueve.
    // Si ni con los botones apilados (32 px) cabe «Enviar» al lado (caja estrecha), la fila misma baja «Enviar» a su
    // propia línea, a la derecha (margin-left:auto solo actúa ahí: en una sola línea la izquierda ocupa todo el sitio).
    FILA + '{flex-wrap:wrap;row-gap:8px}' +
    FILA + ' > .left-wrap{flex:1 1 0%;min-width:32px;flex-wrap:wrap;row-gap:8px}' +
    FILA + ' > .left-wrap > *{flex-shrink:0}' +
    FILA + ' > .right-wrap{flex:none;align-self:flex-start;margin-left:auto}' +
    // Grabando, «Enviar» funciona (el clic lo recibe la capa de encima): que no parezca desactivado (Button.vue disabled:opacity-50).
    FILA_GRABANDO + ' > .right-wrap button[type="submit"]:disabled{opacity:1;cursor:pointer}';
  /** −70 dBFS en amplitud (ESTIMACIÓN; ver la cabecera). */
  var UMBRAL = Math.pow(10, -70 / 20);
  var CADA_MS = 50;
  /** Con menos muestras medidas no se juzga (no se bloquea). */
  var MIN_MUESTRAS = 4;
  var ESPERA_ADJUNTO_MS = 10000;
  /** Tras detener, lo que se espera a que el FileReader de Chatwoot adjunte el audio (ESTIMACIÓN: un audio de minutos se lee en milisegundos). */
  var ESPERA_TRAS_PARAR_MS = 600;
  var TEXTO_MUDO = 'El micrófono no está captando sonido; revisa el micrófono del PC. Este audio no se envía: bórralo con el micrófono tachado y vuelve a grabar.';
  /** Nombres de micrófonos virtuales de otras aplicaciones (solo suenan con esa aplicación en marcha). */
  var MIC_VIRTUAL = /\bvirtual\b|teams audio|zoomaudiodevice|zoom audio device|blackhole|loopback|soundflower/i;
  /** Caracteres de control y de dirección (bidi) que no se enseñan: podrían desordenar o esconder parte del aviso. */
  var INVISIBLES = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
  /** Tope del nombre en el aviso (un nombre de dispositivo normal cabe de sobra). */
  var LARGO_NOMBRE_MIC = 80;

  /** El nombre visible del micrófono de esa grabación (`label` de su pista de audio), o '' si no lo hay. Nunca el `deviceId`. */
  function nombreMicrofono(stream) {
    try {
      var pistas = stream.getAudioTracks();
      var nombre = pistas && pistas[0] && typeof pistas[0].label === 'string' ? pistas[0].label : '';
      nombre = nombre.replace(INVISIBLES, ' ').replace(/\s+/g, ' ').trim();
      // Por puntos de código (Array.from), no por unidades UTF-16: un emoji no se parte por la mitad.
      var letras = Array.from(nombre);
      return letras.length > LARGO_NOMBRE_MIC ? letras.slice(0, LARGO_NOMBRE_MIC - 1).join('') + '…' : nombre;
    } catch (e) {
      return '';
    }
  }

  /** El aviso de un audio mudo: con el nombre del micrófono y cómo cambiarlo, si se sabe; si no, el de siempre. */
  function textoMudo(nombre) {
    if (!nombre) return TEXTO_MUDO;
    return 'El micrófono «' + nombre + '» no está captando sonido' +
      (MIC_VIRTUAL.test(nombre) ? ': parece un micrófono virtual de otra aplicación' : '') +
      '. Este audio no se envía: bórralo con el micrófono tachado, toca el ícono a la izquierda de la dirección → ' +
      'Micrófono, elige otro y vuelve a grabar. Si sigue igual, recarga la página.';
  }

  var original = md.getUserMedia;
  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (texto) { try { console.debug('[audio-guardia] ' + texto); } catch (e) { /* nada */ } };

  /** La última grabación del grabador de la caja de respuesta y, si salió muda, el bloqueo. */
  var ultima = null;
  var bloqueo = null;
  var trabajando = false;
  /** Grababa en la vuelta anterior; y desde cuándo el audio detenido está adjunto (ver ESPERA_TRAS_PARAR_MS). */
  var estabaGrabando = false;
  var listoDesde = 0;
  var envioAplazado = null;

  // ───────────────────────────── (c) las restricciones ─────────────────────────────

  /** Solo audio: mono, con el dispositivo pedido y el procesado de voz encendido, sin pisar lo que se pidió. Pura. */
  function conAudioMono(c) {
    if (!c || !c.audio || c.video) return c;
    var a = c.audio === true ? {} : Object.assign({}, c.audio);
    if (a.channelCount === undefined) a.channelCount = 1;
    ['echoCancellation', 'noiseSuppression', 'autoGainControl'].forEach(function (k) {
      if (a[k] === undefined) a[k] = true;
    });
    return Object.assign({}, c, { audio: a });
  }

  function envoltura(pedidas) {
    var mias = pedidas;
    try { mias = conAudioMono(pedidas); } catch (e) { mias = pedidas; }
    var soloAudio = !!(pedidas && pedidas.audio && !pedidas.video);
    var promesa = original.call(md, mias);
    if (mias !== pedidas) {
      promesa = promesa.catch(function (err) {
        // Un dispositivo que no acepta lo pedido: lo de siempre (lo que pidió Chatwoot).
        if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) return original.call(md, pedidas);
        throw err;
      });
    }
    return promesa.then(function (stream) {
      if (soloAudio) {
        try { medir(stream); } catch (e) { log('no pude medir el audio (' + e.message + '): no se juzga'); }
      }
      return stream;
    });
  }

  // ───────────────────────────── (a) medir ─────────────────────────────

  function medir(stream) {
    var m = { stream: stream, pico: 0, muestras: 0, medible: false, fin: false, silenciosa: false, grabador: grabadorAbierto(), ctx: null, reloj: null, microfono: nombreMicrofono(stream) };
    if (m.grabador) {
      ultima = m;
      bloqueo = null;
    }
    var Contexto = window.AudioContext || window.webkitAudioContext;
    if (!Contexto) return m;
    var ctx = new Contexto();
    var fuente = ctx.createMediaStreamSource(stream);
    var analizador = ctx.createAnalyser();
    analizador.fftSize = 2048;
    fuente.connect(analizador);
    var buf = new Float32Array(analizador.fftSize);
    m.ctx = ctx;
    m.medible = true;
    if (ctx.resume) ctx.resume().catch(function () { /* se queda sin medir: no se juzga */ });
    m.reloj = setInterval(function () {
      var vivas = stream.getAudioTracks().filter(function (t) { return t.readyState !== 'ended'; });
      if (!vivas.length) return finalizar(m);
      // Solo cuenta lo medido con el contexto andando: suspendido, el analizador da ceros que no son silencio.
      if (ctx.state !== 'running') return;
      analizador.getFloatTimeDomainData(buf);
      for (var i = 0; i < buf.length; i++) {
        var v = buf[i] < 0 ? -buf[i] : buf[i];
        if (v > m.pico) m.pico = v;
      }
      m.muestras++;
    }, CADA_MS);
    return m;
  }

  function finalizar(m) {
    if (m.fin) return;
    m.fin = true;
    if (m.reloj) clearInterval(m.reloj);
    try { if (m.ctx && m.ctx.state !== 'closed') m.ctx.close(); } catch (e) { /* nada */ }
    m.silenciosa = m.medible && m.muestras >= MIN_MUESTRAS && m.pico < UMBRAL;
    if (m === ultima && m.grabador && m.silenciosa) {
      bloqueo = m;
      log('grabación muda: pico ' + m.pico.toExponential(2) + ' en ' + m.muestras + ' muestras');
    }
    asegurar();
  }

  // ───────────────────────────── el DOM de Chatwoot ─────────────────────────────

  /** La fila de botones de la caja de respuesta (ReplyBottomPanel.vue): `.left-wrap` y `.right-wrap` con «Enviar». */
  function fila() {
    var izquierdas = document.querySelectorAll('.left-wrap');
    for (var i = 0; i < izquierdas.length; i++) {
      var izq = izquierdas[i];
      var padre = izq.parentElement;
      if (!padre) continue;
      for (var k = 0; k < padre.children.length; k++) {
        var der = padre.children[k];
        if (!der.classList.contains('right-wrap')) continue;
        var enviar = der.querySelector('button[type="submit"]');
        if (enviar) return { fila: padre, izq: izq, der: der, enviar: enviar };
      }
    }
    return null;
  }

  /** El grabador está abierto: el botón del micrófono enseña el micrófono tachado (isRecordingAudio). */
  function grabadorAbierto() {
    var f = fila();
    return !!(f && f.izq.querySelector('.i-ph-microphone-slash'));
  }

  /** El ⏹ del contador mientras graba (`recordingAudioState` vacío → `i-ph-stop`). */
  function botonParar() {
    var f = fila();
    var icono = f && f.izq.querySelector('.i-ph-stop');
    return icono ? icono.closest('button') : null;
  }

  // ───────────────────────────── avisos y «Enviar» ─────────────────────────────

  function ponerAviso(f) {
    var a = document.getElementById(ID_AVISO);
    if (!a) {
      a = document.createElement('div');
      a.id = ID_AVISO;
      a.setAttribute('role', 'alert');
      a.style.cssText = 'margin:6px 12px 0;padding:8px 12px;border-radius:8px;font-size:13px;line-height:1.4;' +
        'background:rgba(166, 107, 17,0.12);border:1px solid rgba(166, 107, 17,0.55);color:inherit';
    }
    // El del audio bloqueado ahora (otro micrófono en otra grabación, otro texto). Solo texto: el nombre nunca es HTML.
    var texto = textoMudo(bloqueo && bloqueo.microfono);
    if (a.textContent !== texto) a.textContent = texto;
    if (a.parentElement !== f.fila.parentElement || a.nextSibling !== f.fila) f.fila.parentElement.insertBefore(a, f.fila);
  }

  function quitar(id) {
    var e = document.getElementById(id);
    if (e) e.remove();
  }

  /** (d) La hoja de estilo de la fila de la caja de respuesta (una sola vez; `detener` la quita). */
  function ponerEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var e = document.createElement('style');
    e.id = ID_ESTILO;
    e.textContent = ESTILO;
    (document.head || document.documentElement).appendChild(e);
  }

  /**
   * (b) Un botón transparente encima de «Enviar» mientras se graba: el de Chatwoot está desactivado y no recibe el clic.
   * (d) Solo sobre la parte de «Enviar» que se ve dentro de la caja de respuesta: nunca una capa invisible sobre otra cosa.
   */
  function ponerEnviarDuranteGrabacion(f) {
    var r = f.enviar.getBoundingClientRect();
    var caja = f.fila.closest ? f.fila.closest('.reply-box') : null;
    var c = caja ? caja.getBoundingClientRect() : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    var izq = Math.max(r.left, c.left, 0);
    var der = Math.min(r.right, c.right, window.innerWidth);
    var arr = Math.max(r.top, c.top, 0);
    var aba = Math.min(r.bottom, c.bottom, window.innerHeight);
    if (der - izq < 1 || aba - arr < 1) {
      quitar(ID_ENVIAR);
      return;
    }
    var b = document.getElementById(ID_ENVIAR);
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      b.id = ID_ENVIAR;
      b.title = 'Detener la grabación y enviar el audio';
      b.setAttribute('aria-label', 'Detener la grabación y enviar el audio');
      b.style.cssText = 'position:fixed;z-index:2147483000;margin:0;padding:0;border:0;background:transparent;cursor:pointer';
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        pararYEnviar();
      });
      document.body.appendChild(b);
    }
    b.style.left = izq + 'px';
    b.style.top = arr + 'px';
    b.style.width = der - izq + 'px';
    b.style.height = aba - arr + 'px';
  }

  function pararYEnviar() {
    var parar = botonParar();
    if (trabajando || !parar) return;
    trabajando = true;
    parar.click();
    var hasta = Date.now() + ESPERA_ADJUNTO_MS;
    /** Cuándo se vio detenido (el ⏹ ya no está): desde ahí, ESPERA_TRAS_PARAR_MS para que el audio quede adjunto. */
    var paradoEn = 0;
    var mirar = function () {
      if (detenido) return;
      var f = fila();
      if (f && grabadorAbierto() && !botonParar() && !paradoEn) paradoEn = Date.now();
      if (ultima && !ultima.fin && paradoEn) finalizar(ultima);
      var listo = f && grabadorAbierto() && paradoEn && Date.now() - paradoEn >= ESPERA_TRAS_PARAR_MS && !f.enviar.disabled && (!ultima || ultima.fin);
      if (listo) {
        trabajando = false;
        if (bloqueo) return asegurar();
        f.enviar.click();
        return;
      }
      if (Date.now() > hasta || !grabadorAbierto()) {
        trabajando = false;
        log('el audio no quedó listo a tiempo: no lo envío; se puede pulsar «Enviar» a mano');
        return;
      }
      setTimeout(mirar, 100);
    };
    setTimeout(mirar, 100);
  }

  /** «Enviar» un momento después, cuando el audio ya está adjunto (y si no salió mudo). */
  function aplazarEnvio() {
    if (envioAplazado) return;
    envioAplazado = setTimeout(function () {
      envioAplazado = null;
      var f = fila();
      if (detenido || !f || !grabadorAbierto() || botonParar() || bloqueo || f.enviar.disabled) return asegurar();
      f.enviar.click();
    }, Math.max(0, listoDesde - Date.now()) + 20);
  }

  /**
   * «Enviar» con la caja del grabador abierta: con un audio mudo adjunto no sale; justo después de detener, se aplaza
   * hasta que el audio esté adjunto. (Mientras se graba, el clic lo recibe el botón de encima: `pararYEnviar`.)
   */
  function alClic(ev) {
    if (!grabadorAbierto()) return;
    var t = ev.target && ev.target.closest ? ev.target.closest('button[type="submit"]') : null;
    var f = fila();
    if (!t || !f || t !== f.enviar) return;
    if (bloqueo) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      var a = document.getElementById(ID_AVISO);
      if (a && a.animate) a.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }], { duration: 240 });
      return;
    }
    if (!botonParar() && (estabaGrabando || Date.now() < listoDesde)) {
      // Detenido después de la última vuelta de `asegurar` (va por requestAnimationFrame): la espera cuenta desde ya.
      if (estabaGrabando) { estabaGrabando = false; listoDesde = Date.now() + ESPERA_TRAS_PARAR_MS; }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      aplazarEnvio();
    }
  }

  /** ¿La tecla va a la caja de respuesta (y no a otro campo de la página, como el buscador)? */
  function enLaCaja(objetivo) {
    if (!objetivo || objetivo === document.body || objetivo === document.documentElement) return true;
    var f = fila();
    return !!(f && f.fila.parentElement && f.fila.parentElement.contains(objetivo)) || !!(objetivo.closest && objetivo.closest('.reply-box'));
  }

  /** Enter: con un audio mudo, no lo manda; grabando, Ctrl/⌘+Enter (o Enter en la caja) detiene y envía; justo al detener, se aplaza. */
  function alTeclear(ev) {
    if (ev.key !== 'Enter' || !grabadorAbierto()) return;
    // U-8 de la auditoría no se aplica: Chatwoot envía con Enter escuchando en todo el documento (useKeyboardEvents),
    // así que con un audio mudo pendiente se bloquea cualquier Enter; mejor eso que mandar un audio vacío al cliente.
    if (bloqueo) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    // Ctrl/⌘+Enter cuenta como de la caja salvo si se escribe en OTRO campo (p. ej. la ficha del panel «Contacto»).
    var t = ev.target;
    var otroCampo = !!(t && t.closest && !t.closest('.reply-box') && t.closest('input, textarea, select, [contenteditable="true"]'));
    var paraLaCaja = ((ev.metaKey || ev.ctrlKey) && !otroCampo) || enLaCaja(ev.target);
    if (!paraLaCaja) return;
    if (botonParar()) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      pararYEnviar();
    } else if (estabaGrabando || Date.now() < listoDesde) {
      if (estabaGrabando) { estabaGrabando = false; listoDesde = Date.now() + ESPERA_TRAS_PARAR_MS; }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      aplazarEnvio();
    }
  }

  // ───────────────────────────── vigilancia ─────────────────────────────

  function asegurar() {
    if (detenido) return;
    var f = fila();
    var abierto = !!(f && f.izq.querySelector('.i-ph-microphone-slash'));
    if (!abierto) {
      // Borrado (micrófono tachado), enviado o fuera de la conversación: el bloqueo se va con su audio.
      bloqueo = null;
      estabaGrabando = false;
      listoDesde = 0;
      if (ultima && !ultima.fin && ultima.grabador) finalizar(ultima);
      quitar(ID_AVISO);
      quitar(ID_ENVIAR);
      return;
    }
    var grabando = !!botonParar();
    if (estabaGrabando && !grabando) listoDesde = Date.now() + ESPERA_TRAS_PARAR_MS;
    estabaGrabando = grabando;
    if (grabando) ponerEnviarDuranteGrabacion(f);
    else {
      quitar(ID_ENVIAR);
      // Chatwoot ya enseña el audio detenido: se juzga ya (no espera a que el micrófono se cierre).
      if (ultima && !ultima.fin && ultima.grabador) return finalizar(ultima);
    }
    if (bloqueo) ponerAviso(f);
    else quitar(ID_AVISO);
  }

  var pendiente = false;
  var observador = new MutationObserver(function () {
    if (pendiente || detenido) return;
    pendiente = true;
    raf(function () { pendiente = false; asegurar(); });
  });
  /**
   * Al detener, Chatwoot solo cambia atributos (la clase del icono ⏹ → ▶ y `disabled` de «Enviar»): se miran esos dos.
   * Este script no escribe ni clases ni `disabled` en el DOM de Chatwoot (sin bucles).
   */
  var OPCIONES_OBSERVADOR = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'disabled'] };

  try {
    md.getUserMedia = envoltura;
  } catch (e) {
    log('no pude envolver getUserMedia (' + e.message + '): el grabador sigue como siempre');
    return;
  }
  ponerEstilo();
  observador.observe(document.body, OPCIONES_OBSERVADOR);
  document.addEventListener('click', alClic, true);
  window.addEventListener('keydown', alTeclear, true);
  var reubicar = function () { if (document.getElementById(ID_ENVIAR)) asegurar(); };
  window.addEventListener('resize', reubicar);
  window.addEventListener('scroll', reubicar, true);

  window.__negocioAudioGuardia = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página: deja getUserMedia como estaba. */
    detener: function () {
      detenido = true;
      observador.disconnect();
      document.removeEventListener('click', alClic, true);
      window.removeEventListener('keydown', alTeclear, true);
      window.removeEventListener('resize', reubicar);
      window.removeEventListener('scroll', reubicar, true);
      if (md.getUserMedia === envoltura) md.getUserMedia = original;
      if (ultima && ultima.reloj) clearInterval(ultima.reloj);
      if (envioAplazado) clearTimeout(envioAplazado);
      quitar(ID_AVISO);
      quitar(ID_ENVIAR);
      quitar(ID_ESTILO);
    },
    conAudioMono: conAudioMono,
    textoMudo: textoMudo,
    umbral: UMBRAL,
  };

  asegurar();
})();
