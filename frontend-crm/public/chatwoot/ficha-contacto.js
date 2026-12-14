/*
 * CHATWOOT-UI: la «Ficha» del panel «Contacto» de la conversación en Chatwoot. Lo carga `cargador.js`,
 * el único script en `DASHBOARD_SCRIPTS`. Sin fork de Chatwoot.
 *
 * FICHA v2 (brief confirmado por el equipo: «Agendar rápido», «Cada dato y todo junto», «Ver y completar
 * en la ficha»). La asesora abre la conversación para agendar (sobre todo asesorías) y la ficha responde, de arriba abajo:
 *  1. Alertas, solo si las hay (riesgo vital, área negocio, consulta negocio pendiente, IA apagada).
 * (Orden desde,: alertas, «Cliente», «Datos de la persona», «Para agendar». La
 *  numeración de abajo es la del brief original.)
 * 2. «Para agendar»: servicio y profesional, el cupo que apartó la IA o la cita (con su estado), el valor que aplica y el pago o abono. CRM-ANUNCIO («el cliente vino de esta publicidad, debo
 *     obtener todos los datos de por donde vino»): debajo del servicio, «Origen» con el anuncio de Meta por el que
 *     llegó (titular, id copiable, medio, fecha y el enlace al anuncio, que abre en otra pestaña), solo si llegó por uno.
 * 3. «Datos de la persona»: cada dato con ✔/✖ y la cuenta «faltan N». Clic en un dato = copiarlo (desde,
 *     editarlo si se puede, y copiar con su botón: ver LLENAR-IA-9NOV). Los que faltan se completan aquí mismo
 *     («Completar», Enter guarda, Esc cancela) y se guardan en el CRM (`PATCH …/ficha/datos`).
 * 4. «Cliente» (desde el siempre abierto y sin temperatura ni autorizaciones; ver `clienteCompleto`): etapa, temperatura, consentimiento, autorización comercial, lo que ya dio según la IA (una
 *     línea, «ver más» abre el resumen), citas, notas y gestiones, y el enlace a la ficha del CRM.
 * «Copiar todo» copia texto plano con los datos de la persona (en su orden), los de la agenda y el origen; NUNCA el resumen de
 * la IA, que puede llevar datos sensibles. La cédula se ve completa (la configuración).
 *
 * EDITAR ETAPA Y TEMPERATURA («acá debería poder modificar los datos»; decisión
 * 2 de las preguntas de opciones de ese día): en «Cliente», si el CRM lo ofrece (`editar`, solo un lead sin convertir con
 * el teléfono verificado), la etapa es un desplegable con las etapas del pipeline estandarizado de las asesoras (si la
 * persona está en OTRO pipeline, `enOtroPipeline`, solo se lee «Ahora: X › Y»: no se la saca de allí desde la ficha)
 * (`PATCH …/ficha/etapa` `{conversacion, etapaId, desdeEtapaId}`: el mismo camino que el panel Pipeline, con historial
 * y auditoría; si otra persona la movió, 409 y se recarga) y la temperatura, tres botones Frío/Tibio/Caliente que la
 * FIJAN («Fijada por <nombre>, <fecha>»; el recálculo no la pisa) y «Volver a automática» (`PATCH …/ficha/temperatura`
 * `{conversacion, nivel}`). Sin `editar`, se ven como siempre (solo lectura).
 *
 * LLENAR CON IA («que las asesoras simplemente opriman el botón y
 * automáticamente se llene el texto que esté en la conversación»): en el encabezado de «Datos de la persona», el botón
 * «Llenar con IA», solo si el CRM lo ofrece (`llenarIa`), la ficha es editable y falta algún dato. Al pulsarlo dice
 * «Leyendo la conversación…» y se desactiva (sin doble clic); el CRM pide al agente los datos de los mensajes de la
 * cliente, llena SOLO los vacíos con lo que pasa la validación y devuelve la ficha (`POST …/ficha/llenar-ia`
 * `{conversacion}` → `{ficha, llenados, para_revisar, sin_datos}`). La ficha se repinta y un aviso corto dice «Se llenaron
 * N datos. Revisa: X» o «No encontré datos en la conversación»; bajo cada dato para revisar, su motivo (nunca el valor).
 * Auditoría: cada petición que trae la ficha (leerla, guardar un dato, la etapa o la temperatura, y
 * «Llenar con IA») lleva un número (`estado.pedido`) y solo pinta lo que trae la ÚLTIMA; una respuesta que llega
 * después de otra petición más nueva solo suelta su botón. La regla del encabezado que deja bajar el botón de línea
 * solo se aplica con el botón presente.
 *
 * LLENAR-IA-9NOV («Si le dan clic al número o a los datos, ellos deberían poder
 * editarlos»; eligió «Clic en el dato = editar»):
 * las asesoras hacían clic en el dato, se copiaba y creían que no se podía editar (el lápiz tenía opacity 0 hasta pasar
 * el ratón). Ahora, en «Datos de la persona», el clic (o Enter/Espacio: es un botón) sobre un dato lleno y editable abre
 * su edición en sitio, con la pista a la vista: cursor de texto, subrayado punteado al pasar el ratón o al enfocar y
 * «Clic para editar». Copiar pasa a un botón SIEMPRE visible junto a cada dato lleno (icono «copy», «Copiar <dato>»),
 * que copia lo mismo que antes y deja el mismo «Copiado». El lápiz oculto se quitó. Un dato que no se puede editar
 * (ficha no editable) sigue copiándose con el clic, como antes. «Copiar todo», igual. El celular se edita solo si el
 * CRM lo manda con `editable: true` (un CRM anterior lo manda de solo lectura, y así se ve); con `fuente: 'whatsapp'`
 * lleva debajo «Número de WhatsApp». El escrito en la ficha (`3XXXXXXXXX`, sin indicativo) se ve como el de WhatsApp,
 * «+57 3XX XXX XXXX», y se copia sin formato. Un valor `chatwoot:<id>` (la llave interna del CRM, H2) nunca se pinta ni se
 * copia: cuenta como vacío (y en «faltan N») y no se edita.
 *
 * ENVIAR DOCUMENTO: en «Cliente», el bloque «Documentos» con el botón «Enviar documento», solo si el CRM lo ofrece
 * (`enviarDocumentos`: quien mira está vinculado a un usuario del CRM con el módulo Documentos). Abre la lista de lo que
 * se puede enviar (los mismos de «Enviar por chat» en Documentos: categoría «Se envía a clientes», con archivo, sin
 * anular y visibles para su rol; `GET …/ficha/documentos?conversacion=N`); al elegir uno, el mensaje (editable, con sus
 * marcas {documento}, {enlace} y {vence}) y su vista previa; «Enviar» pide confirmar y lo manda a ESTA conversación
 * (`POST …/ficha/documentos/<id>/enviar` `{conversacion, texto}`), a nombre del usuario del CRM.
 *
 * Contrato con el CRM: `GET /api/chatwoot-botones/ficha?conversacion=N` y `PATCH /api/chatwoot-botones/ficha/datos`
 * (`{conversacion, campos:{clave: valor|null}}`), los dos con la sesión de Chatwoot de quien mira (`X-Cw-*`). El CRM
 * comprueba que Chatwoot le deja ver esa conversación. Si el CRM la tiene apagada (`CRM_FICHA_CHATWOOT`), no toca nada.
 *
 * Con la ficha a la vista se ocultan (solo a la vista, con un atributo y CSS) 7 secciones nativas: Acciones de
 * conversación, Macros, Información de la conversación, Atributos de contacto, Notas de contacto, Adjuntos y
 * Participantes de la conversación. Y, a («quita esto que sobra»), el bloque nativo
 * del contacto (ContactInfo: avatar, nombre, correo, teléfono, empresa y botones): la ficha lo sustituye arriba por una
 * identidad compacta (nombre, teléfono copiable, tipo y estado).
 * «Conversaciones anteriores» se queda a la vista, debajo de la ficha (EVAL-ANDRES): la
 * bandeja 4 abre una conversación nueva cuando el cliente vuelve tras una resuelta, y ese bloque es el único camino de
 * la asesora a su historial (el menú «Contactos» está oculto).
 *
 * Falla de forma segura (los selectores de Chatwoot pueden cambiar en una versión nueva):
 *  · las secciones se reconocen por su TÍTULO (es y en, sacados de Chatwoot v4.17.1:
 *    app/javascript/dashboard/i18n/locale/{es,en}/conversation.json, CONVERSATION_SIDEBAR.ACCORDION y
 *    CONVERSATION_PARTICIPANTS.SIDEBAR_TITLE) dentro de la lista del panel (ContactPanel.vue: `.list-group` con
 *    AccordionItem.vue, `button.drag-handle h5`). Una sección que no se reconoce, se queda a la vista;
 *  · si no encuentra la lista del panel, no pone nada ni oculta nada (lo dice en `console.debug`);
 *  · solo oculta mientras la ficha está cargada: cargando, con error del CRM o apagada, se ven las secciones nativas.
 * Nunca hay una pantalla rota: en el peor caso se ve el panel de siempre.
 *
 * Aspecto: el de Chatwoot. Solo sus variables (paleta Radix en RGB: `--slate-*`, `--teal-*`, `--amber-*`, `--ruby-*`,
 * `--blue-*`, `--border-weak`, `--alpha-2`, `--solid-1`), que cambian solas con `.dark` (Chatwoot la pone en `body`).
 * El panel lateral es `bg-n-surface-2` de 320–360 px. Iconos Lucide (los mismos de Chatwoot), dibujados en SVG.
 * Todo el texto va con textContent (nunca HTML del servidor).
 *
 * Aquí no hay ningún secreto: la sesión es la cookie `cw_d_session_info` que escribe el propio Chatwoot. Las pruebas
 * (frontend-crm/src/app/chatwoot-botones/ficha-contacto.spec.ts) imitan el DOM de ContactPanel.vue.
 */
(function () {
  'use strict';
  if (window.__negocioFichaContacto) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioFichaContactoSrc || '';
  var API = '';
  var API_DATOS = '';
  var API_ETAPA = '';
  var API_TEMPERATURA = '';
  var API_LLENAR = '';
  var API_PASAR = '';
  var API_LLAMADA = '';
  var API_TAREA = '';
  var API_DOCUMENTOS = '';
  var CRM = '';
  try {
    if (SRC) {
      API = new URL('/api/chatwoot-botones/ficha', SRC).toString();
      API_DATOS = new URL('/api/chatwoot-botones/ficha/datos', SRC).toString();
      API_ETAPA = new URL('/api/chatwoot-botones/ficha/etapa', SRC).toString();
      API_TEMPERATURA = new URL('/api/chatwoot-botones/ficha/temperatura', SRC).toString();
      API_LLENAR = new URL('/api/chatwoot-botones/ficha/llenar-ia', SRC).toString();
      API_PASAR = new URL('/api/chatwoot-botones/ficha/pasar-a-cliente', SRC).toString();
      API_LLAMADA = new URL('/api/chatwoot-botones/ficha/llamada', SRC).toString();
      API_TAREA = new URL('/api/chatwoot-botones/ficha/tarea', SRC).toString();
      API_DOCUMENTOS = new URL('/api/chatwoot-botones/ficha/documentos', SRC).toString();
      CRM = new URL(SRC).origin;
    }
  } catch (e) {
    API = '';
  }
  if (!API) return;

  var ID_FICHA = 'negocio-ficha-contacto';
  var ID_ESTILO = 'negocio-ficha-contacto-estilo';
  var MARCA = 'data-negocio-oculta';
  /** El bloque nativo ContactInfo (avatar, nombre, correo, teléfono, empresa y botones), oculto con la ficha a la vista. */
  var MARCA_CONTACTO = 'data-negocio-oculto-contacto';
  /** El enlace al perfil del contacto que pinta ContactInfo.vue (v4.17.1, `contactProfileLink`, líneas 63-64 y 241). */
  var PERFIL_CONTACTO = /^\/app\/accounts\/\d+\/contacts\/\d+\/?$/;
  /**
   * Los títulos de las secciones que se ocultan (Chatwoot v4.17.1, es y en), en minúsculas. «Conversaciones anteriores»
   * («Previous Conversations») NO está: se queda a la vista (EVAL-ANDRES).
   */
  var TITULOS_OCULTOS = [
    'acciones de conversación', 'macros', 'acciones rápidas', 'información de la conversación', 'atributos de contacto', 'notas de contacto',
    'adjuntos', 'participantes de la conversación',
    'conversation actions', 'conversation information', 'contact attributes', 'contact notes', 'attachments',
    'conversation participants',
  ];
  var RELEER_AL_VOLVER_MS = 30000;
  /** Cargando otra conversación con el CRM ya probado, las secciones siguen ocultas hasta este tiempo (sin parpadeo); después, a la vista. */
  var ESPERA_OCULTAS_MS = 6000;
  /** Lo que dura el «Copiado» en su sitio. */
  var COPIADO_MS = 1600;
  /** Zona del negocio (nombre IANA): la fija `config.js` del panel; sin él, America/Bogota. */
  function zonaNegocio() {
    var c = window.BIZZ_CONFIG;
    return (c && typeof c.zonaHoraria === 'string' && c.zonaHoraria) || 'America/Bogota';
  }

  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (texto) { try { console.debug('[ficha-contacto] ' + texto); } catch (e) { /* nada */ } };
  var normal = function (t) { return String(t || '').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFC'); };

  // ───────────────────────────── sesión y CRM ─────────────────────────────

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

  function cabeceras(extra) {
    var s = sesion();
    if (!s) return null;
    return Object.assign({ 'X-Cw-Access-Token': s['access-token'], 'X-Cw-Client': s.client, 'X-Cw-Uid': s.uid }, extra || {});
  }

  function leer(r) {
    return r.text().then(function (t) {
      var j = {};
      try { j = t ? JSON.parse(t) : {}; } catch (e) { j = {}; }
      return { ok: r.ok, codigo: r.status, cuerpo: j && typeof j === 'object' ? j : {} };
    });
  }

  /**
   * QA (#36): la ficha de una conversación se pide una vez aunque la pidan varios a la vez (la misma
   * promesa mientras está en vuelo) y, al volver a una conversación vista hace menos de FICHA_FRESCA_MS, se pinta la que
   * ya se tenía sin pedirla otra vez (`cargar`). «Actualizar», volver a la pestaña tras RELEER_AL_VOLVER_MS y cada
   * cambio guardado la piden de nuevo.
   */
  var FICHA_FRESCA_MS = 20000;
  var FICHAS_GUARDADAS = 20;
  var fichaEnVuelo = {};
  var fichasVistas = {};
  function pedirFicha(id) {
    var h = cabeceras();
    if (!h) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var clave = String(id);
    if (fichaEnVuelo[clave]) return fichaEnVuelo[clave];
    var p = fetch(API + '?conversacion=' + encodeURIComponent(id), { method: 'GET', headers: h, credentials: 'omit' })
      .then(leer)
      .then(function (r) {
        if (!r.ok) throw new Error(r.cuerpo.mensaje || r.cuerpo.message || 'error ' + r.codigo);
        return r.cuerpo;
      });
    fichaEnVuelo[clave] = p;
    var soltar = function () { if (fichaEnVuelo[clave] === p) delete fichaEnVuelo[clave]; };
    p.then(soltar, soltar);
    return p;
  }

  /** La ficha a la vista, recordada por conversación (`cuenta/id`) con la hora en que llegó del CRM. */
  function recordarFicha() {
    if (estado.fase !== 'lista' || !estado.datos || !estado.clave) return;
    var r = fichasVistas[estado.clave];
    if (r && r.datos === estado.datos) return;
    fichasVistas[estado.clave] = { datos: estado.datos, en: estado.leidaEn || Date.now() };
    var claves = Object.keys(fichasVistas);
    if (claves.length > FICHAS_GUARDADAS) {
      claves.sort(function (a, b) { return fichasVistas[a].en - fichasVistas[b].en; });
      claves.slice(0, claves.length - FICHAS_GUARDADAS).forEach(function (k) { delete fichasVistas[k]; });
    }
  }
  function fichaFresca(clave) {
    var r = fichasVistas[clave];
    return r && Date.now() - r.en < FICHA_FRESCA_MS ? r : null;
  }

  /** PATCH de los datos de la persona. Nunca rechaza: `{ok:true, ficha}` o `{ok:false, codigo, errores, mensaje}`. */
  function guardarDatos(id, campos) {
    return patchFicha(API_DATOS, { conversacion: Number(id), campos: campos });
  }

  /** PATCH de la ficha (datos, etapa o temperatura), con la sesión de Chatwoot. Nunca rechaza (como `guardarDatos`). */
  function patchFicha(url, cuerpo) {
    return enviarFicha(url, 'PATCH', cuerpo);
  }

  /** PATCH o POST a la ficha con la sesión de Chatwoot: `{ok:true, ficha: <cuerpo>}` o `{ok:false, codigo, errores, mensaje}`. */
  function enviarFicha(url, metodo, cuerpo) {
    var h = cabeceras({ 'Content-Type': 'application/json' });
    if (!h) return Promise.resolve({ ok: false, codigo: 0, errores: {}, mensaje: 'sin sesión de Chatwoot' });
    return fetch(url, { method: metodo, headers: h, credentials: 'omit', body: JSON.stringify(cuerpo) })
      .then(leer)
      .then(
        function (r) {
          if (r.ok) return { ok: true, ficha: r.cuerpo };
          var c = r.cuerpo;
          return { ok: false, codigo: r.codigo, errores: c.errores && typeof c.errores === 'object' ? c.errores : {}, mensaje: c.mensaje || c.message || 'error ' + r.codigo };
        },
        function (err) {
          return { ok: false, codigo: 0, errores: {}, mensaje: (err && err.message) || 'sin conexión con el CRM' };
        }
      );
  }

  function conversacionActual() {
    var m = /^\/app\/accounts\/(\d+)\/(?:.*\/)?(?:conversations|inbox-view\/conversation)\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? { cuenta: m[1], id: m[2], clave: m[1] + '/' + m[2] } : null;
  }

  // ───────────────────────────── el panel de Chatwoot ─────────────────────────────

  /**
   * La lista de secciones del panel «Contacto» (ContactPanel.vue: `div.list-group` > Draggable > una por sección, con
   * el AccordionItem dentro: `button.drag-handle` > … > `h5` con el título). `null` si no está como se espera.
   */
  function panelContacto() {
    var titulos = document.querySelectorAll('.list-group button.drag-handle h5');
    for (var i = 0; i < titulos.length; i++) {
      var lista = titulos[i].closest('.list-group');
      if (lista && lista.parentElement) return lista;
    }
    return null;
  }

  /** Cada sección (el hijo de la lista arrastrable) con su título. */
  function secciones(lista) {
    var salida = [];
    var titulos = lista.querySelectorAll('button.drag-handle h5');
    for (var i = 0; i < titulos.length; i++) {
      var el = titulos[i].closest('button.drag-handle');
      el = el && el.parentElement;
      var pasos = 0;
      while (el && el.parentElement && el.parentElement.parentElement !== lista && pasos < 5) {
        el = el.parentElement;
        pasos++;
      }
      if (!el || !el.parentElement || el.parentElement.parentElement !== lista) continue;
      salida.push({ el: el, titulo: normal(titulos[i].textContent) });
    }
    return salida;
  }

  /**
   * QA (#29): el bloque nativo «Conversaciones anteriores» se oculta cuando la ficha ya las lista todas
   * (con el mismo nombre, arriba); si hay más de las que caben o no se pudieron leer, se queda a la vista.
   */
  var TITULOS_HISTORIAL = ['conversaciones anteriores', 'previous conversations'];
  var HISTORIAL_MAX = 8;

  /** Oculta (o enseña) las secciones reconocidas. Las demás no se tocan. */
  function marcar(lista, ocultar) {
    var otras = otrasConversaciones();
    var historialEnLaFicha = !!otras && otras.length <= HISTORIAL_MAX;
    secciones(lista).forEach(function (s) {
      var ocultable = TITULOS_OCULTOS.indexOf(s.titulo) >= 0 || (historialEnLaFicha && TITULOS_HISTORIAL.indexOf(s.titulo) >= 0);
      var quiere = ocultar && ocultable ? '1' : null;
      var tiene = s.el.getAttribute(MARCA);
      if (quiere && tiene !== quiere) s.el.setAttribute(MARCA, quiere);
      else if (!quiere && tiene !== null) s.el.removeAttribute(MARCA);
    });
  }

  function desmarcarTodo() {
    var marcadas = document.querySelectorAll('[' + MARCA + '], [' + MARCA_CONTACTO + ']');
    for (var i = 0; i < marcadas.length; i++) { marcadas[i].removeAttribute(MARCA); marcadas[i].removeAttribute(MARCA_CONTACTO); }
  }

  /**
   * El bloque ContactInfo de Chatwoot. En ContactPanel.vue (v4.17.1) es el hijo que va justo antes de la lista de
   * secciones (`SidebarActionsHeader`, `ContactInfo`, `div.list-group`; la ficha se mete entre los dos últimos). Se
   * reconoce por su enlace al perfil del contacto (`/app/accounts/N/contacts/M`, ContactInfo.vue:63-64), no por clases.
   * `null` si no está así: entonces no se oculta nada.
   */
  function bloqueContacto(lista) {
    var el = lista.previousElementSibling;
    while (el && el.id === ID_FICHA) el = el.previousElementSibling;
    if (!el) return null;
    var enlaces = el.querySelectorAll('a[href]');
    for (var i = 0; i < enlaces.length; i++) {
      if (PERFIL_CONTACTO.test(enlaces[i].getAttribute('href') || '')) return el;
    }
    return null;
  }

  var avisoSinContacto = false;
  /** Oculta (o enseña) el bloque ContactInfo con el mismo criterio que las secciones. Lo que no se reconoce, a la vista. */
  function marcarContacto(lista, ocultar) {
    var el = bloqueContacto(lista);
    var marcados = document.querySelectorAll('[' + MARCA_CONTACTO + ']');
    for (var i = 0; i < marcados.length; i++) if (!ocultar || marcados[i] !== el) marcados[i].removeAttribute(MARCA_CONTACTO);
    if (el && ocultar && !el.hasAttribute(MARCA_CONTACTO)) el.setAttribute(MARCA_CONTACTO, '1');
    if (!el && ocultar && !avisoSinContacto) {
      log('no reconozco el bloque del contacto de Chatwoot (sin enlace /app/accounts/N/contacts/M antes de la lista): se queda a la vista');
      avisoSinContacto = true;
    }
    if (el) avisoSinContacto = false;
  }

  // ───────────────────────────── estilo (solo variables de Chatwoot) ─────────────────────────────

  function css() {
    var F = '#' + ID_FICHA;
    return [
      '[' + MARCA + '="1"], [' + MARCA_CONTACTO + '="1"] { display: none !important; }',
      // QA (#29): lo que queda a la vista de la lista nativa debajo de la ficha («Conversaciones anteriores»
      // cuando hay más de las que lista la ficha) va al mismo ancho que las secciones de la ficha.
      F + ' + .list-group { padding-left: 1rem; padding-right: 1rem; }',
      // Fichas de color: las de Chatwoot (Radix en RGB). Paso 11 para texto de estado sobre el panel (AA en los dos
      // temas, medido), paso 12 sobre el fondo paso 3 de alertas y contadores.
      F + ' { --f-texto: rgb(var(--slate-12, 28 32 36)); --f-suave: rgb(var(--slate-11, 96 100 108)); --f-tenue: rgb(var(--slate-10, 128 131 141));' +
        ' --f-linea: rgb(var(--border-weak, 234 234 234)); --f-hover: rgba(var(--alpha-2, 196, 197, 198, 0.22));' +
        ' --f-relleno: rgb(var(--slate-9, 139 141 152) / 0.1); --f-relleno-fuerte: rgb(var(--slate-9, 139 141 152) / 0.2);' +
        ' --f-borde-entrada: rgb(var(--slate-9, 139 141 152)); --f-entrada: rgb(var(--solid-1, 255 255 255));' +
        ' --f-accion: rgb(var(--blue-11, 8 109 224)); --f-foco: rgb(var(--blue-9, 39 129 246));' +
        ' --f-ok: rgb(var(--teal-11, 0 133 115)); --f-pend: rgb(var(--amber-11, 171 100 0)); --f-bloq: rgb(var(--ruby-11, 202 36 77)); --f-info: rgb(var(--blue-11, 8 109 224));' +
        ' --f-ok-fondo: rgb(var(--teal-3, 224 248 243)); --f-ok-tinta: rgb(var(--teal-12, 13 61 56));' +
        ' --f-pend-fondo: rgb(var(--amber-3, 255 247 194)); --f-pend-tinta: rgb(var(--amber-12, 79 52 34));' +
        ' --f-bloq-fondo: rgb(var(--ruby-3, 254 234 237)); --f-bloq-tinta: rgb(var(--ruby-12, 100 23 43));' +
        ' --f-info-fondo: rgb(var(--blue-3, 233 243 255)); --f-info-tinta: rgb(var(--blue-12, 11 50 101));' +
        ' position: relative; padding: 12px 16px 16px; border-bottom: 1px solid var(--f-linea); color: var(--f-texto); font-size: 13px; line-height: 20px; }',
      F + ' *, ' + F + ' *::before, ' + F + ' *::after { box-sizing: border-box; }',
      F + ' ::selection { background: rgb(var(--blue-9, 39 129 246) / 0.22); }',
      // `.f-sr` es absoluto; sin un ancestro posicionado su caja contenedora es la página y, al estar debajo de la
      // ventana (el panel se desplaza por dentro), la hacía crecer: dos barras. `position: relative` en la ficha lo encierra
      // en el panel que se desplaza.
      F + ' .f-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }',
      F + ' svg.f-ico { width: 14px; height: 14px; flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }',
      // Cabecera
      F + ' .f-cabecera { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; }',
      F + ' .f-titulo { display: flex; align-items: center; gap: 8px; min-width: 0; }',
      F + ' h3.f-h3 { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--f-texto); }',
      F + ' h3.f-nombre { font-size: 15px; line-height: 22px; overflow-wrap: anywhere; }',
      F + ' h3.f-sin-nombre { color: var(--f-suave); font-weight: 500; }',
      F + ' .f-identidad-linea { display: flex; align-items: center; gap: 8px; min-width: 0; margin-top: 2px; }',
      F + ' .f-identidad-linea > .f-valor { flex: 0 0 auto; color: var(--f-suave); }',
      F + ' .f-identidad-linea > .f-valor:hover { color: var(--f-texto); }',
      F + ' .f-acciones { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }',
      // Botones (el «faded slate» y el icono «ghost» de Chatwoot)
      F + ' .f-boton { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; margin: 0; border: 0; border-radius: 8px;' +
        ' background: var(--f-relleno); color: var(--f-texto); font: inherit; font-size: 12px; line-height: 1; font-weight: 500; white-space: nowrap; cursor: pointer;' +
        ' transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1); }',
      F + ' .f-boton:hover:not([aria-disabled="true"]) { background: var(--f-relleno-fuerte); }',
      F + ' .f-boton[aria-disabled="true"] { cursor: progress; color: var(--f-suave); }',
      F + ' .f-icono-boton { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; margin: 0; border: 0; border-radius: 8px;' +
        ' background: transparent; color: var(--f-suave); cursor: pointer; transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1), color 150ms ease-out; }',
      F + ' .f-icono-boton:hover { background: var(--f-hover); color: var(--f-texto); }',
      F + ' :is(button, a, input, select):focus-visible { outline: 2px solid var(--f-foco); outline-offset: 1px; }',
      // Chips (contador y tipo) y estados en línea
      F + ' .f-chip { display: inline-block; min-width: 0; height: 20px; padding: 0 6px; border-radius: 6px; font-size: 12px; line-height: 20px;' +
        ' font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; background: var(--f-relleno); color: var(--f-suave); }',
      F + ' .f-chip[data-tono="ok"] { background: var(--f-ok-fondo); color: var(--f-ok-tinta); }',
      F + ' .f-chip[data-tono="pendiente"] { background: var(--f-pend-fondo); color: var(--f-pend-tinta); }',
      F + ' .f-chip[data-tono="bloqueo"] { background: var(--f-bloq-fondo); color: var(--f-bloq-tinta); }',
      F + ' .f-estados { display: flex; flex-wrap: wrap; gap: 0 12px; }',
      F + ' .f-estado { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--f-suave); }',
      F + ' .f-estado::before { content: ""; width: 6px; height: 6px; border-radius: 9999px; background: currentColor; flex-shrink: 0; }',
      F + ' [data-tono="ok"] { --f-tono: var(--f-ok); }',
      F + ' [data-tono="pendiente"] { --f-tono: var(--f-pend); }',
      F + ' [data-tono="bloqueo"] { --f-tono: var(--f-bloq); }',
      F + ' [data-tono="info"] { --f-tono: var(--f-info); }',
      F + ' .f-estado[data-tono]:not([data-tono="neutro"]) { color: var(--f-tono); }',
      // Alertas
      F + ' .f-alertas { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }',
      F + ' .f-alerta { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; border-radius: 8px; font-weight: 500;' +
        ' background: var(--f-pend-fondo); color: var(--f-pend-tinta); }',
      F + ' .f-alerta[data-tono="bloqueo"] { background: var(--f-bloq-fondo); color: var(--f-bloq-tinta); }',
      F + ' .f-alerta svg.f-ico { margin-top: 3px; color: var(--f-tono); }',
      // Secciones y filas
      F + ' .f-seccion { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--f-linea); }',
      F + ' .f-seccion-cabecera { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }',
      F + ' .f-seccion-titulo { margin: 0; font-size: 13px; line-height: 20px; font-weight: 600; color: var(--f-texto); }',
      // QA (#30): la columna de las etiquetas mide lo que su etiqueta más larga (hasta algo más de la mitad
      // del panel), así «Fecha de nacimiento» va en una línea y «Completar · obligatorio» cabe al lado (antes 5/12 fijos: las
      // etiquetas largas partían en dos y las filas quedaban desiguales).
      F + ' dl.f-filas { display: grid; grid-template-columns: fit-content(55%) minmax(0, 1fr); column-gap: 0.375rem; row-gap: 0.25rem; margin: 0; line-height: 20px; }',
      // #28: una fila a lo ancho (la etiqueta arriba y el control debajo, todo el ancho del panel).
      F + ' dl.f-filas > .f-ancha { grid-column: 1 / -1; }',
      F + ' dl.f-filas > dt.f-ancha { margin-bottom: -0.125rem; }',
      F + ' .f-subtitulo { margin: 10px 0 4px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--f-suave); }',
      F + ' dl.f-filas > dt { display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 12px; line-height: 20px; font-weight: 400; color: var(--f-suave); overflow-wrap: break-word; min-width: 0; }',
      F + ' dl.f-filas > dd { margin: 0; min-width: 0; }',
      F + ' dl.f-filas > dd.f-editando { grid-column: 1 / -1; margin-bottom: 4px; }',
      F + ' .f-marca-dato { display: inline-grid; place-items: center; height: 20px; flex-shrink: 0; color: var(--f-tono, var(--f-suave)); }',
      F + ' .f-linea { display: flex; align-items: baseline; gap: 0 4px; min-width: 0; }',
      // #30: «Completar» y «obligatorio» en una línea si caben; si no, «obligatorio» debajo (igual en todas las filas).
      F + ' .f-linea.f-linea-falta { flex-wrap: wrap; column-gap: 6px; }',
      F + ' .f-linea > .f-valor { flex: 0 1 auto; min-width: 0; }',
      F + ' .f-obligatorio { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--f-bloq); }',
      F + ' .f-valor { display: inline-block; vertical-align: top; max-width: 100%; margin: 0 0 0 -4px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent;' +
        ' color: var(--f-texto); font: inherit; font-size: 13px; line-height: 20px; text-align: left; overflow-wrap: anywhere; font-variant-numeric: tabular-nums;' +
        ' cursor: copy; transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1); }',
      F + ' .f-valor:hover { background: var(--f-hover); }',
      F + ' .f-valor:active { background: var(--f-relleno-fuerte); }',
      F + ' .f-vacio { color: var(--f-suave); }',
      F + ' .f-meta { color: var(--f-suave); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }',
      // CRM-ANUNCIO: el id del anuncio se copia desde su línea, al tamaño de la línea.
      F + ' .f-meta > .f-valor { font-size: 12px; line-height: 18px; }',
      F + ' .f-enlace.f-pequeno { font-size: 12px; line-height: 18px; }',
      F + ' .f-copiado { display: inline-flex; align-items: center; gap: 4px; height: 20px; color: var(--f-ok); font-size: 12px; font-weight: 500; white-space: nowrap;' +
        ' animation: f-aparece 150ms cubic-bezier(0.16, 1, 0.3, 1); }',
      // LLENAR-IA-9NOV: un dato editable se edita con un clic (cursor de texto y subrayado punteado al pasar el ratón o al
      // enfocar; en pantallas táctiles, siempre); copiar va en un botón siempre visible, del tamaño del antiguo lápiz.
      F + ' .f-valor-editable { cursor: text; text-decoration-line: none; text-decoration-style: dotted; text-decoration-thickness: 1px;' +
        ' text-decoration-color: var(--f-suave); text-underline-offset: 3px; }',
      F + ' .f-valor-editable:hover, ' + F + ' .f-valor-editable:focus-visible { text-decoration-line: underline; }',
      '@media (hover: none) { ' + F + ' .f-valor-editable { text-decoration-line: underline; } }',
      F + ' .f-copiar-dato { align-self: center; flex-shrink: 0; width: 1.125rem; height: 1.25rem; margin-left: auto; border-radius: 4px; }',
      // El celular no se parte entre cifras («+57 313 250 947 / 6»).
      F + ' [data-persona="celular"] .f-valor { white-space: nowrap; overflow-wrap: normal; }',
      F + ' .f-texto-boton { display: inline; vertical-align: baseline; margin: 0 0 0 -4px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: var(--f-accion);' +
        ' font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; cursor: pointer; transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1); }',
      F + ' .f-texto-boton:hover { background: var(--f-hover); }',
      F + ' .f-texto-boton.f-pequeno { font-size: 12px; line-height: 18px; }',
      F + ' .f-aviso { display: flex; align-items: flex-start; gap: 6px; margin: 0 0 8px; color: var(--f-suave); font-size: 12px; line-height: 18px; }',
      F + ' .f-aviso svg.f-ico { margin-top: 2px; }',
      // «Llenar con IA»: el botón junto a la cuenta (baja de línea si no cabe), su aviso y el motivo de cada dato a revisar.
      F + ' [data-seccion="persona"] > .f-cabecera-extra { margin: 0 0 6px; }',
      F + ' .f-cabecera-extra { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px; margin-left: auto; }',
      F + ' .f-aviso-llenar[data-tono]:not([data-tono="neutro"]) { color: var(--f-tono); font-weight: 500; }',
      F + ' .f-revisar { color: var(--f-pend); }',
      // Completar en sitio
      F + ' .f-editor { display: flex; align-items: center; gap: 4px; margin: 2px 0 0; }',
      F + ' .f-editor > button { flex-shrink: 0; }',
      F + ' .f-editor-par { flex-wrap: wrap; row-gap: 4px; }',
      F + ' .f-editor-par > select { flex: 1 0 100%; }',
      F + ' .f-editor-par > input.f-entrada { flex: 1 1 0; }',
      // F5: los desplegables llevan el aspecto común de cargador.js (`negocio-select`), a lo ancho de su sitio.
      F + ' .f-entrada { flex: 1 1 auto; width: auto; min-width: 0; height: 28px; margin: 0; padding: 0 8px; border: 1px solid var(--f-borde-entrada); border-radius: 6px;' +
        ' background-color: var(--f-entrada); color: var(--f-texto); font: inherit; font-size: 13px; line-height: 26px; caret-color: var(--f-foco); font-variant-numeric: tabular-nums; }',
      F + ' .f-entrada:focus { outline: 2px solid var(--f-foco); outline-offset: -1px; border-color: transparent; }',
      F + ' .f-entrada[aria-invalid="true"] { border-color: var(--f-bloq); }',
      F + ' .f-entrada[aria-invalid="true"]:focus { outline-color: var(--f-bloq); }',
      F + ' .f-entrada[readonly] { color: var(--f-suave); }',
      F + ' .f-error { margin: 4px 0 0; color: var(--f-bloq); font-size: 12px; line-height: 18px; font-weight: 500; }',
      // Etapa y temperatura editables: el desplegable de la etapa y los tres botones de la temperatura.
      F + ' .f-etapa { width: 100%; }',
      F + ' .f-segmentos { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--f-relleno); }',
      F + ' .f-segmento { height: 24px; padding: 0 8px; margin: 0; border: 0; border-radius: 6px; background: transparent; color: var(--f-suave);' +
        ' font: inherit; font-size: 12px; line-height: 1; font-weight: 500; cursor: pointer; transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1), color 150ms ease-out; }',
      F + ' .f-segmento:hover:not([aria-pressed="true"]):not([aria-disabled="true"]) { color: var(--f-texto); }',
      F + ' .f-segmento[aria-pressed="true"] { background: var(--f-entrada); color: var(--f-texto); box-shadow: 0 1px 2px rgb(0 0 0 / 0.12); }',
      F + ' .f-segmento[aria-disabled="true"] { cursor: progress; }',
      F + ' .f-ayuda { margin: 4px 0 0; color: var(--f-suave); font-size: 12px; line-height: 18px; }',
      // «Cliente», plegado
        ' background: transparent; color: var(--f-texto); font: inherit; text-align: left; cursor: pointer; transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1); }',
      F + ' .f-panel { margin-top: 8px; }',
      F + ' .f-bloque { margin-top: 12px; }',
      // #32: el título y su fecha en una línea si caben; si no, la fecha baja entera (antes el título se partía en dos).
      F + ' .f-bloque-titulo { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 0.5rem; margin: 0 0 2px; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--f-suave); }',
      F + ' .f-bloque-titulo > :first-child { flex: 1 1 auto; min-width: 0; }',
      F + ' .f-bloque-titulo > .f-meta { white-space: nowrap; }',
      F + ' .f-una-linea { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      F + ' .f-resumen { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }',
      // F5: «Otras conversaciones» de la misma persona, una fila por conversación (línea, fecha y estado), enlazada.
      // «Posible mismo contacto», una fila por candidato con su botón (y la confirmación debajo).
      F + ' .f-duplicado { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.375rem 0.5rem; padding: 0.375rem 0.5rem;' +
        ' border: 1px solid var(--f-linea); border-radius: 0.375rem; margin-top: 0.25rem; }',
      F + ' .f-duplicado-datos { flex: 1 1 10rem; min-width: 0; overflow-wrap: anywhere; }',
      F + ' .f-duplicado > .f-meta { flex: 1 0 100%; margin: 0; }',
      F + ' .f-duplicado-acciones { display: flex; flex-wrap: wrap; gap: 0.375rem; margin-left: auto; }',
      F + ' .f-historial { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }',
      F + ' .f-historial a { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 0.5rem; padding: 0.375rem 0.5rem; border-radius: 0.375rem;' +
        ' border: 1px solid var(--f-linea); color: var(--f-texto); text-decoration: none; }',
      F + ' .f-historial a:hover, ' + F + ' .f-historial a:focus-visible { border-color: var(--f-accion); }',
      F + ' .f-historial [data-linea] { min-width: 0; overflow-wrap: anywhere; font-weight: 500; }',
      F + ' .f-historial [data-cuando] { grid-column: 1 / -1; color: var(--f-suave); font-size: 0.75rem; }',
      F + ' .f-historial [data-estado-conv] { color: var(--f-suave); font-size: 0.75rem; white-space: nowrap; }',
      // «Tareas y llamadas»: tareas pendientes (con «Hecha»), registrar una llamada y una tarea nueva.
      F + ' .f-tarea { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.25rem 0.5rem; }',
      F + ' .f-tarea > span { flex: 1 1 9rem; min-width: 0; overflow-wrap: anywhere; }',
      F + ' .f-tarea[data-vencida] > span { color: var(--f-bloq); }',
      F + ' .f-seg-form { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-top: 0.375rem; }',
      F + ' .f-seg-form > .f-entrada { flex: 1 1 8rem; }',
      F + ' .f-seg-form > .f-segmentos { flex-wrap: wrap; }',
      F + ' .f-lista { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-variant-numeric: tabular-nums; }',
      // «Enviar documento»: la lista (una fila por documento, con su categoría), el elegido, el mensaje y su vista previa.
      F + ' .f-docs { list-style: none; margin: 0.25rem 0 0.375rem; padding: 0; display: grid; gap: 0.25rem; }',
      F + ' .f-doc { display: grid; gap: 0.125rem; width: 100%; padding: 0.375rem 0.5rem; margin: 0; border: 1px solid var(--f-linea); border-radius: 0.375rem;' +
        ' background: transparent; color: var(--f-texto); font: inherit; text-align: left; cursor: pointer; }',
      F + ' .f-doc:hover, ' + F + ' .f-doc:focus-visible { border-color: var(--f-accion); }',
      F + ' .f-doc-titulo { min-width: 0; font-weight: 500; overflow-wrap: anywhere; }',
      F + ' .f-doc-elegido { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 0.5rem; margin: 0.25rem 0; }',
      F + ' .f-doc-elegido > .f-doc-titulo { flex: 1 1 10rem; }',
      F + ' .f-etiqueta-doc { display: block; }',
      F + ' textarea.f-entrada.f-area { display: block; width: 100%; height: auto; min-height: 5rem; padding: 0.375rem 0.5rem; line-height: 1.25rem; resize: vertical; white-space: pre-wrap; }',
      F + ' .f-doc-previa { margin: 0.125rem 0 0.25rem; padding: 0.375rem 0.5rem; border-radius: 0.375rem; background: var(--f-relleno); white-space: pre-wrap; overflow-wrap: anywhere; }',
      F + ' .f-confirmar-doc { margin: 0.5rem 0 0; color: var(--f-texto); }',
      F + ' .f-enlace { display: inline-flex; align-items: center; gap: 4px; color: var(--f-accion); font-weight: 500; text-decoration: none; border-radius: 4px; }',
      F + ' .f-enlace:hover { text-decoration: underline; text-underline-offset: 2px; }',
      // Carga y error
      F + ' .f-estado-carga { margin: 8px 0 0; font-size: 12px; line-height: 18px; color: var(--f-suave); }',
      F + ' .f-hueso { height: 12px; margin-top: 10px; border-radius: 4px; background: var(--f-relleno); animation: f-latido 1200ms ease-in-out infinite alternate; }',
      F + ' .f-error-carga { display: flex; align-items: flex-start; gap: 8px; margin: 8px 0 0; }',
      F + ' .f-error-carga svg.f-ico { margin-top: 3px; color: var(--f-bloq); }',
      F + ' .f-error-carga p { margin: 0 0 6px; }',
      '@keyframes f-latido { from { opacity: 0.55; } to { opacity: 1; } }',
      '@keyframes f-aparece { from { opacity: 0; } to { opacity: 1; } }',
      '@media (prefers-reduced-motion: reduce) { ' + F + ' *, ' + F + ' *::before { animation: none !important; transition: none !important; } }',
    ].join('\n');
  }

  function asegurarEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var st = document.createElement('style');
    st.id = ID_ESTILO;
    st.textContent = css();
    (document.head || document.documentElement).appendChild(st);
  }

  // ───────────────────────────── textos ─────────────────────────────

  /** [texto, tono]. Tonos: ok (teal), pendiente (amber), bloqueo (ruby), info (blue), neutro. */
  var TIPO = { cliente: 'Cliente', lead: 'Lead' };
  var TEMPERATURA = { frio: ['Frío', 'info'], tibio: ['Tibio', 'pendiente'], caliente: ['Caliente', 'bloqueo'] };
  var CONSENTIMIENTO = { aceptado: ['Aceptado', 'ok'], rechazado: ['Rechazado', 'bloqueo'], sin_registro: ['Sin registro', 'pendiente'] };
  var AUTORIZACION = {
    aceptada: ['Aceptada', 'ok'], rechazada: ['Rechazada', 'bloqueo'], retirada: ['Retirada (pidió no recibir mensajes)', 'bloqueo'],
    sin_registro: ['Sin registro', 'pendiente'], sin_dato: ['Sin dato', 'neutro'],
  };
  var TIPO_CITA = { asesoria: 'Asesoría', servicio: 'Servicio', control: 'Control' };
  var ESTADO_CITA = {
    propuesta: ['Por confirmar', 'pendiente'], confirmada_local: ['Confirmada', 'ok'], asistio: ['Asistió', 'ok'],
    no_asistio: ['No asistió', 'bloqueo'], cancelada: ['Cancelada', 'bloqueo'], liberada: ['Liberada', 'neutro'],
  };
  var ESTADO_CUPO = { apartada: ['Apartado', 'pendiente'], confirmada: ['Confirmado', 'ok'], liberada: ['Liberado', 'neutro'], vencida: ['Vencido', 'bloqueo'] };
  var ESTADO_PAGO = {
    iniciado: ['Iniciado', 'pendiente'], pago_pendiente_validacion: ['Por validar', 'pendiente'], validado_humano: ['Validado', 'ok'],
    rechazado: ['Rechazado', 'bloqueo'], reintegrado: ['Reintegrado', 'neutro'],
  };
  var MOTIVO_VALOR = { nueva: 'Cliente nueva', antigua_menos_2: 'Vino hace menos de 2 años', antigua_2_a_3: 'Vino hace 2 a 3 años: 50 %', promocion: 'Promoción' };
  var TIPO_DOC = { CC: 'Cédula de ciudadanía', CE: 'Cédula de extranjería', PA: 'Pasaporte', TI: 'Tarjeta de identidad' };
  /** CRM-ANUNCIO: el `media_type` del anuncio de Meta. */
  var MEDIO = { video: 'Video', image: 'Imagen' };
  var GESTION = {
    llamada_saliente: 'Llamada saliente', llamada_entrante: 'Llamada entrante', contesto: 'Contestó', no_contesto: 'No contestó',
    volver_a_llamar: 'Volver a llamar', agendo: 'Agendó', no_interesa: 'No le interesa',
  };
  /** Los resultados de una llamada, en el orden de los botones de «Tareas y llamadas». */
  var RESULTADOS_LLAMADA = ['contesto', 'no_contesto', 'volver_a_llamar', 'agendo', 'no_interesa'];
  /** Las alertas de bloqueo van primero (riesgo vital arriba de todo); las demás, pendientes. */
  var ALERTA = {
    riesgo_vital: ['Riesgo vital: escribirle ya y avisar a la Profesional Valeria.', 'bloqueo', 0],
    area_negocio: ['Atendida hace menos de 1 año: va al área negocio, no la agenda contact center.', 'bloqueo', 2],
    consulta_negocio: ['Consulta negocio pendiente con la Profesional Valeria.', 'pendiente', 3],
    ia_apagada: ['La IA está apagada en esta conversación.', 'pendiente', 4],
    no_asiste: ['No asistió a varias citas: confírmale bien la próxima.', 'pendiente', 5],
  };
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

  var par = function (mapa, valor) { return mapa[valor] || [String(valor || '').replace(/_/g, ' '), 'neutro']; };
  var de = function (mapa, valor) { return mapa[valor] || String(valor || '').replace(/_/g, ' '); };
  var dos = function (n) { return (n < 10 ? '0' : '') + n; };
  var ahora = function () { return Date.now(); };

  var SEMANA_CORTA = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  function enNegocio(iso) {
    var ms = iso ? Date.parse(iso) : NaN;
    if (isNaN(ms)) return null;
    var v = {};
    new Intl.DateTimeFormat('en-US', { timeZone: zonaNegocio(), year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).forEach(function (x) { v[x.type] = x.value; });
    return { anio: Number(v.year), mes: Number(v.month) - 1, dia: Number(v.day), semana: SEMANA_CORTA[v.weekday], hora: Number(v.hour) % 24, minuto: Number(v.minute) };
  }
  function hoy() { return enNegocio(new Date(ahora()).toISOString()); }
  /** «10:00 a. m.» (con espacios que no parten la línea). */
  function horaTexto(p) {
    return (p.hora % 12 || 12) + ':' + dos(p.minuto) + '\u00a0' + (p.hora < 12 ? 'a.\u00a0m.' : 'p.\u00a0m.');
  }
  function diaTexto(p, conSemana) {
    var h = hoy();
    return (conSemana ? DIAS[p.semana] + ' ' : '') + p.dia + ' ' + MESES[p.mes] + (h && h.anio !== p.anio ? ' ' + p.anio : '');
  }
  /** «jue 6 nov · 10:00 a. m.» en hora del negocio (el año, solo si no es este). */
  function fechaHora(iso) {
    var p = enNegocio(iso);
    return p ? diaTexto(p, true) + ' · ' + horaTexto(p) : '';
  }
  function fechaSola(iso) {
    var p = enNegocio(iso);
    return p ? diaTexto(p, false) : '';
  }
  /** «hoy · 5:30 p. m.», «mañana · …» o la fecha con hora. */
  function relativo(iso) {
    var p = enNegocio(iso);
    var h = hoy();
    if (!p || !h) return '';
    var dif = Math.round((Date.UTC(p.anio, p.mes, p.dia) - Date.UTC(h.anio, h.mes, h.dia)) / 86400000);
    if (dif === 0) return 'hoy · ' + horaTexto(p);
    if (dif === 1) return 'mañana · ' + horaTexto(p);
    if (dif === -1) return 'ayer · ' + horaTexto(p);
    return fechaHora(iso);
  }
  function hoyIso() {
    var h = hoy();
    return h ? h.anio + '-' + dos(h.mes + 1) + '-' + dos(h.dia) : '';
  }

  function nacimiento(valor) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(valor || ''));
    return m ? { anio: +m[1], mes: +m[2] - 1, dia: +m[3] } : null;
  }
  function edadDe(n) {
    var h = hoy();
    var e = h.anio - n.anio;
    if (h.mes < n.mes || (h.mes === n.mes && h.dia < n.dia)) e--;
    return e;
  }

  /** «$ 300.000»; 0 es «Gratis». */
  function pesos(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n === 0) return 'Gratis';
    return '$\u00a0' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  // ───────────────────────────── el modelo de la ficha ─────────────────────────────

  var vacio = function (c) { return c.valor === null || c.valor === undefined || String(c.valor).trim() === ''; };
  var esLista = function (c) { return Array.isArray(c.opciones) && c.opciones.length > 0; };

  /** Lo de «Para agendar». Con un CRM anterior a la v2 (sin `agendar`), sale de `intereses` y `citas.proxima`. */
  function agendaDe(f) {
    var a = f.agendar && typeof f.agendar === 'object' ? f.agendar : null;
    var intereses = Array.isArray(f.intereses) ? f.intereses.filter(Boolean) : [];
    return {
      servicio: (a && a.servicio) || null,
      interes: intereses.length ? intereses.join(', ') : null,
      profesional: (a && a.profesionalPreferido) || null,
      cupoIa: (a && a.cupoIa) || null,
      cita: a ? a.cita || null : (f.citas && f.citas.proxima) || null,
      valor: (a && a.valor) || null,
      pago: (a && a.pago) || null,
    };
  }

  /**
   * CRM-ANUNCIO: el anuncio por el que llegó, con su forma comprobada: el id, solo dígitos; el enlace, solo `https://`
   * (nunca `javascript:`). Cualquier otra cosa en `origen` (p. ej. un `ctwa_clid`) ni se lee. Sin un id válido, `null`:
   * no hay fila y nada se rompe.
   */
  function origenDe(f) {
    var o = f && f.origen;
    if (!o || typeof o !== 'object') return null;
    // la conversación es de una línea de WhatsApp por QR. Solo su rótulo, en una línea y recortado.
    if (o.tipo === 'linea_qr') {
      var linea = typeof o.linea === 'string' ? o.linea.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      return linea ? { lineaQr: linea } : null;
    }
    if (o.tipo !== 'anuncio') return null;
    var id = typeof o.anuncioId === 'string' && /^\d{1,30}$/.test(o.anuncioId) ? o.anuncioId : null;
    if (!id) return null;
    var url = null;
    if (typeof o.url === 'string' && /^https:\/\/\S+$/i.test(o.url)) {
      try { url = new URL(o.url).protocol === 'https:' ? o.url : null; } catch (e) { url = null; }
    }
    return {
      id: id,
      titular: typeof o.titular === 'string' && o.titular.trim() ? o.titular.trim() : null,
      url: url,
      medio: typeof o.tipoMedio === 'string' && o.tipoMedio ? o.tipoMedio : null,
      fecha: typeof o.fecha === 'string' ? o.fecha : null,
    };
  }
  var textoOrigen = function (o) { return o.lineaQr ? o.lineaQr : 'Anuncio: ' + (o.titular || 'sin titular'); };
  /** Lo que se copia del origen (y su línea en «Copiar todo», sin el «Origen: »). */
  var copiaOrigen = function (o) { return o.lineaQr ? o.lineaQr : textoOrigen(o) + ' · id ' + o.id + (o.url ? ' · ' + o.url : ''); };

  /**
   * LLENAR-IA-9NOV (H2): `chatwoot:<id>` es la llave interna de una persona sin número en el CRM, nunca un dato. Un CRM
   * anterior la manda como celular: aquí no se pinta ni se copia.
   */
  var esLlaveInterna = function (v) { return typeof v === 'string' && /^\s*chatwoot:/i.test(v); };

  function personaDe(f) {
    var d = f.datosPersona;
    if (!d || !Array.isArray(d.campos)) return null;
    // LLENAR-IA-9NOV: un valor `chatwoot:…` cuenta como vacío y no se edita; el CRM anterior lo contó como lleno, así que
    // la cuenta de lo que falta lo suma.
    var limpios = [];
    var campos = d.campos.filter(function (c) { return c && c.clave; }).map(function (c) {
      if (!esLlaveInterna(c.valor)) return c;
      var sin = Object.assign({}, c, { valor: null, editable: false });
      limpios.push(sin);
      return sin;
    });
    var obligatoriosLimpios = limpios.filter(function (c) { return c.obligatorio; }).length;
    return {
      editable: d.editable !== false,
      aviso: d.aviso || null,
      campos: campos,
      faltan: typeof d.faltan === 'number' ? d.faltan + limpios.length : campos.filter(vacio).length,
      faltanObligatorios: typeof d.faltanObligatorios === 'number' ? d.faltanObligatorios + obligatoriosLimpios : campos.filter(function (c) { return c.obligatorio && vacio(c); }).length,
    };
  }
  /**
   * LLENAR-IA-9NOV: el celular se edita solo si el CRM lo dice expresamente (`editable: true`); un CRM anterior lo manda
   * de solo lectura (`editable: false`) o sin decirlo. Los demás datos, salvo `editable: false`.
   */
  var editableCampo = function (m, c) {
    if (!m.editable) return false;
    return c.clave === 'celular' ? c.editable === true : c.editable !== false;
  };

  /** Es el número de un documento (no su tipo). */
  var esNumeroDoc = function (clave) { return /documento$/.test(clave) && clave.indexOf('tipo_') < 0; };
  /** El tipo de documento que acompaña a un número: `documento` → `tipo_documento`. */
  function tipoDocumentoDe(m, c) {
    if (!esNumeroDoc(c.clave)) return null;
    var clave = c.clave.replace(/documento$/, 'tipo_documento');
    var t = m.campos.filter(function (x) { return x.clave === clave; })[0];
    return t && !vacio(t) ? String(t.valor) : null;
  }

  /**
   * Solo para leer: «+57 300 000 0101» y, en CC/CE/TI, «1.000.000.001». Un pasaporte (letras y números, desde)
   * se ve tal cual. Lo que se copia sigue siendo el valor sin formato.
   */
  function legible(clave, v, tipo) {
    // LLENAR-IA-9NOV: el celular escrito en la ficha (`3XXXXXXXXX`, sin indicativo) se ve igual que el de WhatsApp.
    var tel = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(v) || /^(3\d{2})(\d{3})(\d{4})$/.exec(v);
    if (clave === 'celular' && tel) return '+57\u00a0' + tel[1] + '\u00a0' + tel[2] + '\u00a0' + tel[3];
    if (esNumeroDoc(clave) && tipo !== 'PA' && /^\d{6,}$/.test(v)) return v.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return v;
  }

  function mostrarCampo(c, tipo) {
    if (vacio(c)) return '';
    var v = String(c.valor);
    if (c.textos) return (c.textos[v] || v) + (c.detalleTexto ? ' · ' + c.detalleTexto : '');
    if (esLista(c)) return TIPO_DOC[v] ? v + ' · ' + TIPO_DOC[v] : v;
    if (c.clave === 'celular' || esNumeroDoc(c.clave)) return legible(c.clave, v, tipo);
    if (c.clave === 'fecha_nacimiento') {
      var n = nacimiento(v);
      if (!n) return v;
      var e = typeof c.edad === 'number' ? c.edad : edadDe(n);
      return n.dia + ' ' + MESES[n.mes] + ' ' + n.anio + ' · ' + e + (e === 1 ? ' año' : ' años');
    }
    return v;
  }
  /** Lo que va al portapapeles: el valor tal cual (la fecha, DD/MM/AAAA; el tipo, su código). */
  function copiaCampo(c) {
    if (vacio(c)) return '';
    var v = String(c.valor);
    if (c.textos) return mostrarCampo(c, null);
    if (c.clave === 'fecha_nacimiento') {
      var n = nacimiento(v);
      return n ? dos(n.dia) + '/' + dos(n.mes + 1) + '/' + n.anio : v;
    }
    return v;
  }

  function textoCita(c) {
    var partes = [fechaHora(c.inicio), de(TIPO_CITA, c.tipo), par(ESTADO_CITA, c.estado)[0], c.profesional || ''];
    return partes.filter(Boolean).join(' · ');
  }
  function textoCupo(c) {
    return [fechaHora(c.inicio), par(ESTADO_CUPO, c.estado)[0], c.vence ? 'vence ' + relativo(c.vence) : '', c.servicio || ''].filter(Boolean).join(' · ');
  }
  /**
   * El porqué del valor sin repetir el monto, que ya se ve encima: el CRM escribe «$150.000 (50 %): la atendieron…»,
   * «Gratis: la atendieron…» o «$300.000 (cliente nueva). Si ya vino…». Un texto que no empieza por un monto, tal cual.
   */
  function porqueValor(v) {
    var t = String(v.texto || '').trim();
    var sin = t.replace(/^(?:Gratis|\$\s?[\d.]+)\s*/, '');
    if (sin !== t) {
      sin = sin.replace(/^\(([^)]*)\)/, '$1').replace(/^:\s*/, '');
      sin = sin.charAt(0).toUpperCase() + sin.slice(1);
    }
    return sin || MOTIVO_VALOR[v.motivo] || '';
  }
  function textoValor(v) {
    return [pesos(v.montoCop), porqueValor(v)].filter(Boolean).join(' · ');
  }
  function textoPago(p) {
    return [pesos(p.montoCop), par(ESTADO_PAGO, p.estado)[0], fechaSola(p.fecha)].filter(Boolean).join(' · ');
  }

  /**
   * «Copiar todo»: texto plano con los datos de la persona en el orden de su formulario (el del CRM) y después la agenda, con
   * el origen (CRM-ANUNCIO) debajo del servicio. NUNCA el resumen de la IA ni las notas (pueden llevar datos de
   * salud). Puro (lo prueban las specs).
   */
  function textoParaCopiar(f) {
    var lineas = [];
    var m = personaDe(f);
    if (m) {
      m.campos.forEach(function (c) { lineas.push(c.etiqueta + ': ' + (vacio(c) ? '(falta)' : copiaCampo(c))); });
    } else {
      lineas.push('Nombre: ' + (nombreVisible(f) || '(falta)'));
      lineas.push('Celular: ' + ((f.contacto && f.contacto.telefono && !esLlaveInterna(f.contacto.telefono) && f.contacto.telefono) || '(falta)'));
    }
    var a = agendaDe(f);
    lineas.push('Servicio: ' + (a.servicio || (a.interes ? a.interes + ' (interés)' : '(sin definir)')));
    var o = origenDe(f);
    if (o) lineas.push('Origen: ' + copiaOrigen(o));
    lineas.push('Profesional: ' + (a.profesional || '(sin preferencia)'));
    if (a.cita) lineas.push('Cita: ' + textoCita(a.cita));
    if (a.cupoIa) lineas.push('Cupo de la IA: ' + textoCupo(a.cupoIa));
    if (!a.cita && !a.cupoIa) lineas.push('Cita: (sin cupo ni cita)');
    if (a.valor) lineas.push('Valor: ' + textoValor(a.valor));
    if (a.pago) lineas.push('Pago: ' + textoPago(a.pago));
    return lineas.join('\n').replace(/[\u00a0\u202f]/g, ' ');
  }

  /** La línea de «lo que ya dio según la IA»: la del CRM o, si no la trae, la nota sin su encabezado. */
  function lineaDeResumen(r) {
    if (r.linea) return String(r.linea);
    return String(r.texto || '').split('\n')[0].replace(/^Agente de IA.*?Por qué:\s*/, '');
  }

  // ───────────────────────────── piezas del DOM ─────────────────────────────

  function nodo(tag, atributos, hijos) {
    var e = document.createElement(tag);
    Object.keys(atributos || {}).forEach(function (k) {
      if (atributos[k] !== null && atributos[k] !== undefined && atributos[k] !== false) e.setAttribute(k, atributos[k] === true ? '' : atributos[k]);
    });
    (hijos || []).forEach(function (h) {
      if (h === null || h === undefined || h === '') return;
      e.appendChild(typeof h === 'string' ? document.createTextNode(h) : h);
    });
    return e;
  }

  /** Iconos Lucide (los de Chatwoot), en SVG. `copiar` es «copy»: «Copiar todo» y, desde LLENAR-IA-9NOV, cada dato. */
  var ICONOS = {
    copiar: [['rect', { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }], ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }]],
    actualizar: [['path', { d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }], ['path', { d: 'M21 3v5h-5' }]],
    ok: [['path', { d: 'M20 6 9 17l-5-5' }]],
    falta: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
    flecha: [['path', { d: 'm9 18 6-6-6-6' }]],
    alerta: [['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
    info: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M12 16v-4' }], ['path', { d: 'M12 8h.01' }]],
    externo: [['path', { d: 'M15 3h6v6' }], ['path', { d: 'M10 14 21 3' }], ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }]],
    // Lucide «file-text»: «Enviar documento».
    documento: [['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }], ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }], ['path', { d: 'M10 9H8' }], ['path', { d: 'M16 13H8' }], ['path', { d: 'M16 17H8' }]],
    // Lucide «sparkles»: «Llenar con IA».
    ia: [
      ['path', { d: 'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z' }],
      ['path', { d: 'M20 3v4' }], ['path', { d: 'M22 5h-4' }], ['path', { d: 'M4 17v2' }], ['path', { d: 'M5 18H3' }],
    ],
  };
  function icono(nombre) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'f-ico');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    (ICONOS[nombre] || []).forEach(function (p) {
      var e = document.createElementNS(ns, p[0]);
      Object.keys(p[1]).forEach(function (k) { e.setAttribute(k, String(p[1][k])); });
      s.appendChild(e);
    });
    return s;
  }

  function boton(clase, hijos, accion, atributos) {
    var b = nodo('button', Object.assign({ type: 'button', class: clase }, atributos || {}), hijos);
    b.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); accion(b, ev); });
    return b;
  }

  var estadoEnLinea = function (texto, tono) { return nodo('span', { class: 'f-estado', 'data-tono': tono || 'neutro' }, [texto]); };
  var meta = function (texto) { return texto ? nodo('div', { class: 'f-meta' }, [texto]) : null; };
  var vacioTexto = function (texto) { return nodo('span', { class: 'f-vacio' }, [texto]); };

  /** Un valor que se copia con un clic (y dice «Copiado» en su sitio). */
  function valorCopiable(texto, copia, etiqueta, foco, nodos) {
    return boton('f-valor', nodos || [texto], function (b) { copiarDato(copia || texto, etiqueta, b); }, {
      title: 'Copiar', 'aria-label': etiqueta + ': ' + texto + '. Copiar', 'data-foco': foco || null, 'data-copiar-valor': '',
    });
  }

  /**
   * LLENAR-IA-9NOV: un dato de la persona que se edita con un clic (y con Enter o Espacio: es un botón). Lleva `data-editar`
   * (el que abre la edición de un dato lleno) y el `data-foco` del valor, al que vuelve el foco al guardar o cancelar.
   */
  function valorEditable(c, texto, nodos) {
    return boton('f-valor f-valor-editable', nodos || [texto], function () { abrirEdicion(c); }, {
      title: 'Clic para editar', 'aria-label': 'Editar ' + c.etiqueta + ': ' + texto, 'data-foco': 'valor:' + c.clave, 'data-editar': c.clave,
    });
  }

  /** LLENAR-IA-9NOV: el botón de copiar de un dato lleno, siempre visible; copia lo mismo que copiaba el clic en el valor. */
  function botonCopiarDato(c) {
    return boton('f-icono-boton f-copiar-dato', [icono('copiar')], function (b) { copiarDato(copiaCampo(c), c.etiqueta, b); }, {
      title: 'Copiar', 'aria-label': 'Copiar ' + c.etiqueta, 'data-copiar-dato': c.clave, 'data-foco': 'copiar:' + c.clave,
    });
  }

  /** Un correo se parte después de la @ y antes de cada punto, nunca a mitad de palabra. */
  function cortable(texto) {
    var salida = [];
    var trozo = '';
    var cortar = function () { if (trozo) salida.push(document.createTextNode(trozo), document.createElement('wbr')); trozo = ''; };
    String(texto).split('').forEach(function (ch) {
      if (ch === '.') cortar();
      trozo += ch;
      if (ch === '@') cortar();
    });
    if (trozo) salida.push(document.createTextNode(trozo));
    return salida;
  }

  /** Una fila «etiqueta · valor». `ancha`: la etiqueta arriba y el valor debajo, a todo el ancho (#28). */
  function fila(dl, etiqueta, hijos, atributos, ancha) {
    var dt = nodo('dt', { class: ancha ? 'f-ancha' : null }, [etiqueta]);
    var dd = nodo('dd', Object.assign({ 'data-campo': etiqueta, class: ancha ? 'f-ancha' : null }, atributos || {}), hijos);
    dl.appendChild(dt);
    dl.appendChild(dd);
    return dd;
  }

  // ───────────────────────────── estado ─────────────────────────────

  /**
   * `confiable`: el CRM ya dio una ficha en esta página (al cambiar de conversación no se enseñan las secciones mientras
   * carga). `edicion`: el dato que se está completando ({clave, valor, error, guardando}). `foco`: a dónde vuelve el foco
   * del teclado después de repintar.
   */
  var estado = {
    clave: null, conversacion: null, fase: 'nada', datos: null, error: '', pedido: 0, leidaEn: 0, version: 0, pintada: -1,
    confiable: false, lenta: false, edicion: null, foco: null, verResumen: false,
    // Etapa o temperatura guardándose ('etapa' | 'temperatura' | null) y su error ({campo, texto} | null).
    cambiando: null, errorCliente: null,
    // «Llenar con IA» trabajando y su aviso ({texto, tono, revisar: {clave: motivo}} | null).
    llenando: false, avisoLlenar: null,
    // «Pasar a cliente»: pidiendo confirmación, trabajando y su aviso ({texto, tono} | null).
    confirmarPaso: false, pasando: false, avisoPaso: null,
    // F5: las otras conversaciones de la misma persona ({contacto, lista, fase} | null).
    historial: null,
    // otro contacto que parece la misma persona ({contacto, lista, fase, confirmar, uniendo, aviso} | null).
    duplicados: null,
    // QA: el desplegable abierto (su `data-foco`; #28).
    desplegable: null,
    // «Tareas y llamadas»: la llamada que se está registrando ({resultado, nota, volverEl}), la tarea nueva ({titulo, fecha} |
    // null), si algo se está guardando y su aviso ({texto, tono} | null).
    llamada: null, tareaNueva: null, guardandoSeg: false, avisoSeg: null,
    // «Enviar documento»: la lista abierta ({fase, lista, texto, horas, aperturas, elegido, mensaje, confirmar, enviando,
    // error} | null) y el aviso del último envío ({texto, tono} | null).
    docs: null, avisoDoc: null,
  };
  var relojLenta = null;
  var relojAnuncio = null;
  var relojAnuncioBorrar = null;

  function repintar() {
    estado.version++;
    asegurar();
  }

  /** Lo que oye un lector de pantalla: «Copiado», «Guardado» y los errores (`aria-live`). */
  function anunciar(texto) {
    var raiz = document.getElementById(ID_FICHA);
    var zona = raiz && raiz.querySelector('[data-anuncio]');
    if (!zona) return;
    zona.textContent = '';
    if (relojAnuncio) clearTimeout(relojAnuncio);
    if (relojAnuncioBorrar) clearTimeout(relojAnuncioBorrar);
    relojAnuncio = setTimeout(function () { zona.textContent = texto; }, 30);
    relojAnuncioBorrar = setTimeout(function () { zona.textContent = ''; }, 6000);
  }

  // ───────────────────────────── copiar ─────────────────────────────

  function alPortapapeles(texto) {
    var porTextarea = function () {
      var t = document.createElement('textarea');
      t.value = texto;
      t.setAttribute('readonly', '');
      t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(t);
      t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      t.remove();
      return ok;
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(texto).then(function () { return true; }, function () { return porTextarea(); });
    }
    return Promise.resolve(porTextarea());
  }

  /** «Copiado» discreto junto al valor (sin repintar: el foco no se mueve). */
  function copiarDato(texto, etiqueta, ancla) {
    alPortapapeles(String(texto).replace(/[\u00a0\u202f]/g, ' ')).then(function (ok) {
      if (!ok) { anunciar('No se pudo copiar ' + etiqueta + ': selecciónalo a mano.'); return; }
      anunciar('Copiado: ' + etiqueta + '.');
      if (!ancla.isConnected) return;
      var previo = ancla.parentElement && ancla.parentElement.querySelector('[data-copiado]');
      if (previo) previo.remove();
      var marca = nodo('span', { class: 'f-copiado', 'data-copiado': '', 'aria-hidden': 'true' }, [icono('ok'), 'Copiado']);
      ancla.insertAdjacentElement('afterend', marca);
      setTimeout(function () { marca.remove(); }, COPIADO_MS);
    });
  }

  function copiarTodo(b) {
    if (estado.fase !== 'lista' || !estado.datos) return;
    alPortapapeles(textoParaCopiar(estado.datos)).then(function (ok) {
      if (!ok) { anunciar('No se pudo copiar: selecciona el texto a mano.'); return; }
      anunciar('Copiados los datos de la persona y la agenda.');
      var texto = b.querySelector('[data-texto]');
      if (!texto || !b.isConnected) return;
      texto.textContent = 'Copiado';
      setTimeout(function () { if (texto.isConnected) texto.textContent = 'Copiar todo'; }, COPIADO_MS);
    });
  }

  // ───────────────────────────── completar en sitio ─────────────────────────────

  /**
   * El tipo y el número de un documento van JUNTOS al CRM (lo exige su validación). Si al editar uno el otro está vacío,
   * el editor muestra los dos en la misma línea, el tipo primero, y los guarda a la vez (auditoría F2-).
   */
  var PAREJA = {
    tipo_documento: 'documento', documento: 'tipo_documento',
  };
  function campoEn(m, clave) {
    return (m && m.campos.filter(function (x) { return x.clave === clave; })[0]) || null;
  }
  var textoDe = function (c) { return c && !vacio(c) ? String(c.valor) : ''; };

  function abrirEdicion(c) {
    if ((estado.edicion && estado.edicion.guardando) || estado.llenando) return;
    var m = personaDe(estado.datos);
    var claves = [c.clave];
    var p = PAREJA[c.clave] ? campoEn(m, PAREJA[c.clave]) : null;
    if (p && vacio(p) && editableCampo(m, p)) claves = esLista(p) ? [p.clave, c.clave] : [c.clave, p.clave];
    var valores = {};
    claves.forEach(function (k) { valores[k] = textoDe(campoEn(m, k)); });
    estado.edicion = { clave: c.clave, claves: claves, valores: valores, errores: [], invalidas: {}, guardando: false };
    estado.foco = 'entrada:' + c.clave;
    repintar();
  }

  function cerrarEdicion(c) {
    estado.edicion = null;
    estado.foco = (vacio(c) ? 'editar:' : 'valor:') + c.clave;
    repintar();
  }

  function guardar() {
    var e = estado.edicion;
    if (!e || e.guardando) return;
    var m = personaDe(estado.datos);
    var principal = campoEn(m, e.clave);
    var campos = {};
    var cambia = false;
    e.claves.forEach(function (k) {
      var v = String(e.valores[k] === null || e.valores[k] === undefined ? '' : e.valores[k]).trim();
      campos[k] = v === '' ? null : v;
      if (v !== textoDe(campoEn(m, k))) cambia = true;
    });
    if (!cambia) { cerrarEdicion(principal); return; }
    e.guardando = true;
    e.errores = [];
    e.invalidas = {};
    estado.foco = 'entrada:' + e.clave;
    var clave = estado.clave;
    var etiquetas = e.claves.map(function (k) { return campoEn(m, k).etiqueta; }).join(' y ');
    var numero = ++estado.pedido;
    repintar();
    guardarDatos(estado.conversacion, campos).then(function (r) {
      if (detenido || estado.clave !== clave || estado.edicion !== e) return;
      // Ya no es la última petición: no pinta lo que trae; el editor sigue abierto para volver a guardar.
      if (numero !== estado.pedido) { e.guardando = false; repintar(); return; }
      if (r.ok && r.ficha && r.ficha.activo === true) {
        estado.datos = r.ficha;
        estado.leidaEn = Date.now();
        estado.edicion = null;
        estado.foco = (campos[e.clave] === null ? 'editar:' : 'valor:') + e.clave;
        repintar();
        anunciar('Guardado: ' + etiquetas + '.');
        return;
      }
      if (r.ok) {
        // El CRM apagó la ficha entre medias: se vuelve al panel nativo.
        estado.fase = 'apagada';
        estado.datos = null;
        estado.edicion = null;
        repintar();
        return;
      }
      // F2-6: cada error con la etiqueta de su campo cuando no es el único del editor («Tipo de documento: …»); los de un
      // campo que está en el editor lo marcan (aria-invalid). Lo que no es de un campo, tal cual.
      var errores = r.errores || {};
      var varios = e.claves.length > 1;
      var otras = Object.keys(errores).filter(function (k) { return k !== 'general' && e.claves.indexOf(k) < 0; });
      e.claves.concat(otras).forEach(function (k) {
        if (!errores[k]) return;
        if (e.claves.indexOf(k) >= 0) e.invalidas[k] = true;
        var x = campoEn(m, k);
        var prefijo = varios || k !== e.clave ? (x ? x.etiqueta : k.replace(/_/g, ' ')) + ': ' : '';
        e.errores.push({ clave: k, texto: prefijo + String(errores[k]) });
      });
      if (errores.general) e.errores.push({ clave: 'general', texto: String(errores.general) });
      if (!e.errores.length) e.errores.push({ clave: 'general', texto: r.codigo === 422 ? String(r.mensaje) : 'No se pudo guardar: ' + r.mensaje + '.' });
      e.guardando = false;
      var primera = e.claves.filter(function (k) { return e.invalidas[k]; })[0];
      estado.foco = 'entrada:' + (primera || e.clave);
      repintar();
      anunciar('No se guardó ' + etiquetas + ': ' + e.errores.map(function (x) { return x.texto; }).join(' '));
    });
  }

  // ───────────────────────────── llenar con IA ─────────────────────────────

  /**
   * Hay algún dato vacío que la asesora puede completar. El celular cuenta solo si el CRM lo manda editable
   * (LLENAR-IA-9NOV); un `chatwoot:…` nunca (no se edita).
   */
  function faltaEditable(m) {
    return !!m && m.editable && m.campos.some(function (c) { return vacio(c) && editableCampo(m, c); });
  }

  /** El aviso corto de lo que hizo la IA: «Se llenaron N datos. Revisa: X» o «No encontré datos en la conversación». */
  function avisoDeLlenado(r, m) {
    var llenados = Array.isArray(r.llenados) ? r.llenados : [];
    var revisar = (Array.isArray(r.para_revisar) ? r.para_revisar : []).filter(function (x) { return x && x.clave; });
    var motivos = {};
    revisar.forEach(function (x) { motivos[x.clave] = String(x.motivo || 'Revísalo en la conversación.'); });
    if (r.sin_datos === true || (!llenados.length && !revisar.length)) return { texto: 'No encontramos datos en la conversación.', tono: 'neutro', revisar: {} };
    var n = llenados.length;
    var texto = n === 0 ? 'No se llenó ningún dato.' : n === 1 ? 'Se llenó 1 dato.' : 'Se llenaron ' + n + ' datos.';
    if (revisar.length) {
      texto += ' Revisa: ' + revisar.map(function (x) { var c = campoEn(m, x.clave); return c ? c.etiqueta : String(x.clave).replace(/_/g, ' '); }).join(', ') + '.';
    }
    return { texto: texto, tono: revisar.length ? 'pendiente' : 'ok', revisar: motivos };
  }

  function llenarConIa() {
    if (estado.llenando || estado.fase !== 'lista' || !estado.datos || estado.edicion) return;
    var clave = estado.clave;
    estado.llenando = true;
    estado.avisoLlenar = null;
    estado.foco = 'llenar-ia';
    repintar();
    anunciar('Leyendo la conversación…');
    var numero = ++estado.pedido;
    enviarFicha(API_LLENAR, 'POST', { conversacion: Number(estado.conversacion) }).then(function (r) {
      if (detenido || estado.clave !== clave) return;
      estado.llenando = false;
      // Auditoría: después salió otra petición (p. ej. «Actualizar»): manda la suya; esta solo suelta el botón.
      if (numero !== estado.pedido) { repintar(); return; }
      var cuerpo = r.ok ? r.ficha || {} : null;
      if (cuerpo && cuerpo.ficha && cuerpo.ficha.activo === true) {
        estado.datos = cuerpo.ficha;
        estado.leidaEn = Date.now();
        estado.avisoLlenar = avisoDeLlenado(cuerpo, personaDe(estado.datos));
        estado.foco = 'llenar-ia';
        repintar();
        anunciar(estado.avisoLlenar.texto);
        return;
      }
      if (cuerpo && cuerpo.ficha && cuerpo.ficha.activo === false) {
        // El CRM apagó la ficha entre medias: se vuelve al panel nativo.
        estado.fase = 'apagada';
        estado.datos = null;
        repintar();
        return;
      }
      var e = (r && r.errores) || {};
      var motivo = e.general || (r && r.mensaje) || 'respuesta inesperada del CRM; vuelve a intentarlo';
      estado.avisoLlenar = { texto: 'No se pudo llenar con IA: ' + String(motivo).replace(/\.$/, '') + '.', tono: 'bloqueo', revisar: {} };
      estado.foco = 'llenar-ia';
      repintar();
      anunciar(estado.avisoLlenar.texto);
    });
  }

  // ───────────────────────────── pasar a cliente ─────────────────────────────

  /**
   * «Pasar a cliente» con los datos que ya tiene el lead (`POST …/ficha/pasar-a-cliente` `{conversacion}`). El CRM
   * decide si lo crea o lo une al cliente que ya existe (por celular o documento) y devuelve la ficha ya como cliente;
   * si faltan datos o quien lo pulsa no tiene acceso a Clientes, `errores.general` lo dice.
   */
  function pasarACliente() {
    if (estado.pasando || estado.fase !== 'lista' || !estado.datos) return;
    var clave = estado.clave;
    estado.pasando = true;
    estado.avisoPaso = null;
    estado.foco = 'pasar-cliente';
    repintar();
    anunciar('Pasando a cliente…');
    var numero = ++estado.pedido;
    enviarFicha(API_PASAR, 'POST', { conversacion: Number(estado.conversacion) }).then(function (r) {
      if (detenido || estado.clave !== clave) return;
      estado.pasando = false;
      estado.confirmarPaso = false;
      var cuerpo = r.ok ? r.ficha || {} : null;
      if (cuerpo && cuerpo.ficha && cuerpo.ficha.activo === true) {
        if (numero === estado.pedido) {
          estado.datos = cuerpo.ficha;
          estado.leidaEn = Date.now();
        }
        var res = (cuerpo.resultado && cuerpo.resultado.resultado) || '';
        estado.avisoPaso = { texto: res === 'enlazado' ? 'Listo: quedó unida a su ficha de cliente.' : res === 'ya_era_cliente' ? 'Ya era cliente.' : 'Listo: ya está en Clientes.', tono: 'ok' };
        repintar();
        anunciar(estado.avisoPaso.texto);
        return;
      }
      var e = (r && r.errores) || {};
      var motivo = e.general || (r && r.mensaje) || 'respuesta inesperada del CRM; vuelve a intentarlo';
      estado.avisoPaso = { texto: 'No se pasó a cliente: ' + String(motivo).replace(/\.$/, '') + '.', tono: 'bloqueo' };
      repintar();
      anunciar(estado.avisoPaso.texto);
    });
  }

  /** Los datos con que quedaría (el documento ya viene enmascarado del CRM). */
  function datosDelPlan(plan) {
    var d = (plan && plan.datos) || {};
    var nombre = [d.nombres, d.primerApellido, d.segundoApellido].filter(Boolean).join(' ');
    var doc = d.documento ? [d.tipoDocumento, d.documento].filter(Boolean).join(' ') : 'sin documento';
    return [nombre || 'sin nombre', doc].join(' · ');
  }

  /** El bloque de «Pasar a cliente» en «Cliente»: el botón, la confirmación con lo que pasará, el motivo o el aviso. */
  function bloqueCliente(f) {
    var p = f.pasarACliente;
    var aviso = estado.avisoPaso
      ? nodo('p', { class: 'f-aviso f-aviso-llenar', 'data-aviso-paso': '', 'data-tono': estado.avisoPaso.tono, role: 'status' }, [
        icono(estado.avisoPaso.tono === 'ok' ? 'ok' : 'alerta'), nodo('span', {}, [estado.avisoPaso.texto]),
      ])
      : null;
    if (!p || typeof p !== 'object') return aviso ? nodo('div', { class: 'f-bloque', 'data-bloque': 'cliente' }, [aviso]) : null;
    var hijos = [nodo('div', { class: 'f-bloque-titulo' }, ['Cliente'])];
    // «Marcar como cliente» de una etapa la dejó pendiente porque le faltan datos; el CRM la pasa sola cuando estén.
    if (p.pendiente && p.pendiente.motivo) {
      hijos.push(nodo('p', { class: 'f-aviso', 'data-paso-pendiente': '' }, [icono('info'), nodo('span', {}, [
        'Falta pasarla a cliente' + (p.pendiente.etapa ? ' (etapa «' + p.pendiente.etapa + '»)' : '') + ': ' + String(p.pendiente.motivo) +
        ' Cuando estén esos datos, el CRM la pasa sola.',
      ])]));
    }
    if (!p.puede) {
      hijos.push(nodo('p', { class: 'f-aviso', 'data-paso-motivo': '' }, [icono('info'), nodo('span', {}, [String(p.motivo || 'No se puede pasar a cliente desde aquí.')])]));
    } else if (estado.confirmarPaso && p.plan) {
      hijos.push(nodo('p', { class: 'f-resumen', 'data-paso-plan': '' }, [String(p.plan.mensaje || '')]));
      hijos.push(nodo('p', { class: 'f-meta', 'data-paso-datos': '' }, [datosDelPlan(p.plan)]));
      if (p.plan.saleDe) hijos.push(nodo('p', { class: 'f-meta', 'data-paso-sale': '' }, ['Sale del pipeline «' + p.plan.saleDe.pipeline + '» (etapa «' + p.plan.saleDe.etapa + '»).']));
      hijos.push(nodo('div', { class: 'f-cabecera-extra' }, [
        boton('f-boton', [estado.pasando ? 'Pasando…' : 'Confirmar'], pasarACliente, {
          'data-confirmar-paso': '', 'data-foco': 'pasar-cliente', 'aria-disabled': estado.pasando ? 'true' : null, 'aria-busy': estado.pasando ? 'true' : null,
        }),
        boton('f-texto-boton f-pequeno', ['Cancelar'], function () {
          estado.confirmarPaso = false;
          estado.foco = 'pasar-cliente';
          repintar();
        }, { 'data-cancelar-paso': '' }),
      ]));
    } else {
      hijos.push(boton('f-boton', ['Pasar a cliente'], function () {
        estado.confirmarPaso = true;
        estado.avisoPaso = null;
        estado.foco = 'pasar-cliente';
        repintar();
      }, { 'data-pasar-cliente': '', 'data-foco': 'pasar-cliente', title: 'Crea su ficha de cliente con los datos que ya tiene. Si ya existe, no la duplica.' }));
    }
    if (aviso) hijos.push(aviso);
    return nodo('div', { class: 'f-bloque', 'data-bloque': 'cliente' }, hijos);
  }

  /** Teclado numérico solo con CC/CE/TI: el pasaporte lleva letras (el CRM lo guarda en mayúscula). */
  function tecladoDocumento(entrada, tipoDoc) {
    if (tipoDoc && tipoDoc !== 'PA') entrada.setAttribute('inputmode', 'numeric');
    else entrada.removeAttribute('inputmode');
    if (tipoDoc === 'PA') entrada.setAttribute('autocapitalize', 'characters');
    else entrada.removeAttribute('autocapitalize');
  }

  function control(c, e, idsError, idAyuda, tipoDoc) {
    var propios = idsError.filter(function (x) { return x.clave === c.clave || x.clave === 'general'; }).map(function (x) { return x.id; });
    var comunes = {
      class: 'f-entrada', 'aria-label': c.etiqueta, 'data-foco': 'entrada:' + c.clave, 'data-entrada': c.clave,
      'aria-invalid': e.invalidas[c.clave] ? 'true' : null, 'aria-describedby': propios.concat([idAyuda]).join(' '),
    };
    var valor = e.valores[c.clave] || '';
    var entrada;
    if (esLista(c)) {
      entrada = nodo('select', Object.assign({ disabled: e.guardando }, comunes, { class: 'negocio-select' }));
      if (!valor || c.textos) entrada.appendChild(nodo('option', { value: '' }, [c.textos ? 'Sin saber todavía' : 'Elige el tipo']));
      c.opciones.forEach(function (o) {
        var texto = c.textos && c.textos[o] ? c.textos[o] : TIPO_DOC[o] ? o + ' · ' + TIPO_DOC[o] : String(o);
        entrada.appendChild(nodo('option', { value: o }, [texto]));
      });
    } else {
      var tipo = c.clave === 'fecha_nacimiento' ? 'date' : c.clave === 'correo' ? 'email' : c.clave === 'celular' ? 'tel' : 'text';
      entrada = nodo('input', Object.assign({
        // LLENAR-IA-9NOV: el celular, con el teclado de teléfono.
        type: tipo, inputmode: tipo === 'tel' ? 'tel' : null, autocomplete: 'off', spellcheck: 'false', readonly: e.guardando,
        min: tipo === 'date' ? '1900-01-01' : null, max: tipo === 'date' ? hoyIso() : null,
        maxlength: tipo === 'date' ? null : c.clave === 'direccion' ? '300' : '120',
      }, comunes));
      if (esNumeroDoc(c.clave)) tecladoDocumento(entrada, tipoDoc);
    }
    entrada.value = valor;
    var anotar = function () {
      if (!estado.edicion) return;
      estado.edicion.valores[c.clave] = entrada.value;
      // Con el tipo y el número juntos, el teclado del número sigue al tipo elegido.
      var numero = esLista(c) && PAREJA[c.clave] && entrada.form && entrada.form.querySelector('[data-entrada="' + PAREJA[c.clave] + '"]');
      if (numero) tecladoDocumento(numero, entrada.value);
    };
    entrada.addEventListener('input', anotar);
    entrada.addEventListener('change', anotar);
    return entrada;
  }

  function editor(c, tipoDoc) {
    var e = estado.edicion;
    var m = personaDe(estado.datos);
    var idAyuda = 'negocio-ficha-ayuda-' + c.clave;
    var idsError = e.errores.map(function (x) { return { clave: x.clave, id: 'negocio-ficha-error-' + x.clave, texto: x.texto }; });
    var tipoVivo = function (k) {
      var t = PAREJA[k] && e.claves.indexOf(PAREJA[k]) >= 0 ? e.valores[PAREJA[k]] : null;
      return t || tipoDoc;
    };
    var controles = e.claves.map(function (k) { return control(campoEn(m, k) || c, e, idsError, idAyuda, tipoVivo(k)); });
    var guardarBoton = nodo('button', { type: 'submit', class: 'f-boton', 'data-guardar': '', 'aria-disabled': e.guardando ? 'true' : null }, [e.guardando ? 'Guardando…' : 'Guardar']);
    var cancelar = boton('f-icono-boton', [icono('falta')], function () { cerrarEdicion(c); }, { 'aria-label': 'Cancelar', title: 'Cancelar (Esc)', 'data-cancelar': '' });
    var par = controles.length > 1;
    var form = nodo('form', { class: par ? 'f-editor f-editor-par' : 'f-editor', novalidate: true, 'data-editor': c.clave },
      controles.concat([guardarBoton, cancelar]));
    // Al guardar se lee el valor vivo de cada control (también lo que rellena el navegador sin evento «input»).
    var leerYGuardar = function () {
      if (estado.edicion === e && !e.guardando) controles.forEach(function (x) { e.valores[x.getAttribute('data-entrada')] = x.value; });
      guardar();
    };
    form.addEventListener('submit', function (ev) { ev.preventDefault(); ev.stopPropagation(); leerYGuardar(); });
    form.addEventListener('keydown', function (ev) {
      // Que Chatwoot no reciba las teclas de la edición (sus atajos de teclado).
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); cerrarEdicion(c); return; }
      // Enter guarda desde cualquiera de los campos (también en el select, que no envía el formulario por sí solo).
      if (ev.key === 'Enter' && controles.indexOf(ev.target) >= 0) { ev.preventDefault(); leerYGuardar(); }
    });
    return [form].concat(
      idsError.map(function (x) { return nodo('p', { class: 'f-error', id: x.id, 'data-error-campo': x.clave }, [x.texto]); }),
      [nodo('p', { class: 'f-ayuda', id: idAyuda }, [par ? 'El tipo y el número van juntos · Enter guarda · Esc cancela' : 'Enter guarda · Esc cancela'])]
    );
  }

  // ───────────────────────────── pintar ─────────────────────────────

  /**
   * Con la ficha lista, la cabecera es la identidad (el bloque nativo del contacto se oculta): el nombre (el de la persona
   * del CRM o, si no hay, el de Chatwoot), el teléfono legible y copiable, y el tipo con su estado. Sin la ficha, «Ficha».
   */
  function botonCopiarTodo() {
    return boton('f-boton', [icono('copiar'), nodo('span', { 'data-texto': '' }, ['Copiar todo'])], copiarTodo, {
      'data-copiar': '', 'data-foco': 'copiar-todo', title: 'Copia los datos de la persona y la agenda (sin el resumen de la IA)',
    });
  }

  /**
   * F5: lo que no es un nombre: un teléfono (sin nombre de perfil, Chatwoot pone el número), el id de usuario
   * de Instagram, Facebook o WhatsApp sin número (solo cifras, o «US.123…») y la llave interna del CRM (`chatwoot:<id>`).
   */
  var NO_ES_NOMBRE = /^(?:\+?[\d\s().-]+|[A-Z]{2}\.[A-Za-z0-9]{6,}|chatwoot:\d+)$/;
  /**
   * El nombre que se enseña: el de la persona del CRM; si es un número o un id, el de Chatwoot (el del perfil de la red);
   * si tampoco, el usuario de la red (@usuario). Vacío si no hay ninguno.
   */
  function nombreVisible(f) {
    var p = f && f.persona;
    var contacto = (f && f.contacto) || {};
    var candidatos = [p && p.nombre, contacto.nombre];
    for (var i = 0; i < candidatos.length; i++) {
      var t = String(candidatos[i] || '').trim();
      if (t && !NO_ES_NOMBRE.test(t)) return t;
    }
    var usuario = String(contacto.usuario || '').trim().replace(/^@/, '');
    return usuario ? '@' + usuario : '';
  }

  function cabecera() {
    var f = estado.fase === 'lista' ? estado.datos : null;
    var p = f && f.persona;
    var contacto = (f && f.contacto) || {};
    var nombre = f ? nombreVisible(f) : '';
    var titulo = nodo('div', { class: 'f-titulo' }, [
      f
        ? nodo('h3', { class: nombre ? 'f-h3 f-nombre' : 'f-h3 f-nombre f-sin-nombre', 'data-nombre': '' }, [nombre || 'Sin nombre'])
        : nodo('h3', { class: 'f-h3' }, ['Ficha']),
    ]);
    var acciones = nodo('div', { class: 'f-acciones' });
    // «Copiar todo» va frente a «Datos de la persona»; aquí, solo si esa sección no sale.
    if (f && !personaDe(f)) acciones.appendChild(botonCopiarTodo());
    acciones.appendChild(boton('f-icono-boton', [icono('actualizar')], function () { cargar(true); }, {
      title: 'Actualizar la ficha', 'aria-label': 'Actualizar la ficha', 'data-actualizar': '', 'data-foco': 'actualizar',
    }));
    var fila1 = nodo('div', { class: 'f-cabecera' }, [titulo, acciones]);
    if (!f) return fila1;
    var tipo = p ? de(TIPO, p.tipo) + (p.estado ? ' · ' + String(p.estado).replace(/_/g, ' ') : '') : 'Sin ficha en el CRM';
    var tel = contacto.telefono && !esLlaveInterna(contacto.telefono) ? String(contacto.telefono) : '';
    return nodo('div', { class: 'f-identidad', 'data-identidad': '' }, [
      fila1,
      nodo('div', { class: 'f-identidad-linea' }, [
        tel ? valorCopiable(legible('celular', tel), tel, 'Teléfono', 'valor:telefono') : null,
        nodo('span', { class: 'f-chip', 'data-tipo': '', title: tipo }, [tipo]),
      ]),
    ]);
  }

  function alertas(f) {
    var lista = (Array.isArray(f.alertas) ? f.alertas : []).filter(function (a) { return a && (a.texto || a.clave); });
    if (!lista.length) return null;
    var orden = function (a) { return ALERTA[a.clave] ? ALERTA[a.clave][2] : 9; };
    lista = lista.map(function (a, i) { return { a: a, i: i }; }).sort(function (x, y) { return orden(x.a) - orden(y.a) || x.i - y.i; }).map(function (x) { return x.a; });
    return nodo('ul', { class: 'f-alertas', role: 'list', 'aria-label': 'Alertas', 'data-alertas': '' }, lista.map(function (a) {
      var tono = ALERTA[a.clave] ? ALERTA[a.clave][1] : 'pendiente';
      var texto = a.texto || (ALERTA[a.clave] ? ALERTA[a.clave][0] : String(a.clave).replace(/_/g, ' '));
      return nodo('li', { class: 'f-alerta', 'data-tono': tono, 'data-alerta': a.clave || '' }, [icono('alerta'), nodo('span', {}, [String(texto)])]);
    }));
  }

  function seccion(id, titulo, extra) {
    var cab = nodo('div', { class: 'f-seccion-cabecera' }, [nodo('h4', { class: 'f-seccion-titulo', id: 'negocio-ficha-t-' + id }, [titulo]), extra || null]);
    return nodo('section', { class: 'f-seccion', 'data-seccion': id, 'aria-labelledby': 'negocio-ficha-t-' + id }, [cab]);
  }

  function seccionAgendar(f) {
    var a = agendaDe(f);
    var s = seccion('agendar', 'Para agendar');
    var dl = nodo('dl', { class: 'f-filas' });
    if (a.servicio) fila(dl, 'Servicio', [valorCopiable(a.servicio, null, 'Servicio', 'valor:servicio')]);
    else if (a.interes) fila(dl, 'Servicio', [valorCopiable(a.interes, null, 'Servicio', 'valor:servicio'), meta('Interés; aún sin servicio elegido')]);
    else fila(dl, 'Servicio', [vacioTexto('Sin definir')]);
    var o = origenDe(f);
    if (o && o.lineaQr) {
      // la línea por QR por la que escribe (la atienden solo personas).
      fila(dl, 'Origen', [valorCopiable(o.lineaQr, o.lineaQr, 'Origen', 'valor:origen')], { 'data-origen': '', 'data-linea-qr': '' });
    } else if (o) {
      var dia = o.fecha ? fechaSola(o.fecha) : '';
      var detalle = [o.medio ? de(MEDIO, o.medio) : '', dia ? 'escribió el ' + dia : ''].filter(Boolean).join(' · ');
      fila(dl, 'Origen', [
        valorCopiable(textoOrigen(o), copiaOrigen(o), 'Origen', 'valor:origen'),
        nodo('div', { class: 'f-meta', 'data-anuncio-id': '' }, ['Id ', valorCopiable(o.id, o.id, 'Id del anuncio', 'valor:anuncio-id')]),
        meta(detalle ? detalle.charAt(0).toUpperCase() + detalle.slice(1) : ''),
        o.url
          ? nodo('a', { class: 'f-enlace f-pequeno', href: o.url, target: '_blank', rel: 'noopener noreferrer', 'data-anuncio-enlace': '' }, [
            'Ver el anuncio', icono('externo'), nodo('span', { class: 'f-sr' }, [' (se abre en otra pestaña)']),
          ])
          : null,
      ], { 'data-origen': '' });
    }
    fila(dl, 'Profesional', [a.profesional ? valorCopiable(a.profesional, null, 'Profesional', 'valor:profesional') : vacioTexto('Sin preferencia')]);
    if (a.cita) {
      var c = a.cita;
      var ec = par(ESTADO_CITA, c.estado);
      var estados = [estadoEnLinea(ec[0], ec[1])];
      if (c.confirmoCliente === true) estados.push(estadoEnLinea('El cliente confirmó', 'ok'));
      else if (c.confirmoCliente === false) estados.push(estadoEnLinea('Sin confirmar por el cliente', 'pendiente'));
      fila(dl, 'Cita', [
        valorCopiable(fechaHora(c.inicio), null, 'Cita', 'valor:cita'),
        meta([de(TIPO_CITA, c.tipo), c.profesional || ''].filter(Boolean).join(' · ')),
        nodo('div', { class: 'f-estados' }, estados),
      ]);
    }
    if (a.cupoIa) {
      var cu = a.cupoIa;
      var ecu = par(ESTADO_CUPO, cu.estado);
      var venceMs = cu.vence ? Date.parse(cu.vence) : NaN;
      var estCupo = [estadoEnLinea(ecu[0], ecu[1])];
      if (!isNaN(venceMs)) estCupo.push(venceMs < ahora() ? estadoEnLinea('Venció ' + relativo(cu.vence), 'bloqueo') : estadoEnLinea('Vence ' + relativo(cu.vence), ecu[1] === 'ok' ? 'neutro' : 'pendiente'));
      fila(dl, 'Cupo de la IA', [
        valorCopiable(fechaHora(cu.inicio), null, 'Cupo de la IA', 'valor:cupo'),
        cu.servicio && cu.servicio !== a.servicio ? meta(cu.servicio) : null,
        nodo('div', { class: 'f-estados' }, estCupo),
      ]);
    }
    if (!a.cita && !a.cupoIa) fila(dl, 'Cita', [vacioTexto('Sin cupo ni cita')]);
    if (a.valor) {
      var ult = f.antiguedad && f.antiguedad.ultimaAtencion ? 'Última atención: ' + fechaSola(f.antiguedad.ultimaAtencion) : '';
      fila(dl, 'Valor', [
        valorCopiable(pesos(a.valor.montoCop), String(a.valor.montoCop), 'Valor', 'valor:valor'),
        meta(porqueValor(a.valor)),
        meta(ult),
      ]);
    } else {
      fila(dl, 'Valor', [vacioTexto('Sin calcular')]);
    }
    if (a.pago) {
      var ep = par(ESTADO_PAGO, a.pago.estado);
      fila(dl, 'Pago', [
        valorCopiable(pesos(a.pago.montoCop), String(a.pago.montoCop), 'Pago', 'valor:pago'),
        nodo('div', { class: 'f-estados' }, [estadoEnLinea(ep[0], ep[1]), a.pago.fecha ? nodo('span', { class: 'f-meta' }, [fechaSola(a.pago.fecha)]) : null]),
      ]);
    } else {
      fila(dl, 'Pago', [vacioTexto('Sin pago')]);
    }
    s.appendChild(dl);
    return s;
  }

  function seccionPersona(f) {
    var m = personaDe(f);
    if (!m) return null;
    var tono = m.faltan === 0 ? 'ok' : m.faltanObligatorios > 0 ? 'bloqueo' : 'pendiente';
    var cuenta = m.faltan === 0 ? 'Completos' : 'faltan ' + m.faltan + (m.faltanObligatorios > 0 ? ' · ' + m.faltanObligatorios + (m.faltanObligatorios === 1 ? ' obligatorio' : ' obligatorios') : '');
    var chip = nodo('span', { class: 'f-chip', 'data-tono': tono, 'data-faltan': String(m.faltan) }, [cuenta]);
    // «Llenar con IA», solo si el CRM lo ofrece, la ficha es editable y falta algún dato.
    var llenar = f.llenarIa === true && faltaEditable(m)
      ? boton('f-boton', [icono('ia'), nodo('span', { 'data-texto': '' }, [estado.llenando ? 'Leyendo la conversación…' : 'Llenar con IA'])], llenarConIa, {
        'data-llenar-ia': '', 'data-foco': 'llenar-ia', 'aria-disabled': estado.llenando || estado.edicion ? 'true' : null, 'aria-busy': estado.llenando ? 'true' : null,
        title: estado.edicion ? 'Termina primero el dato que estás completando' : 'Lee los mensajes del cliente y llena solo los datos que faltan',
      })
      : null;
    // «Copiar todo» frente al título; la cuenta de lo que falta y «Llenar con IA», en la línea de abajo.
    var s = seccion('persona', 'Datos de la persona', botonCopiarTodo());
    s.appendChild(nodo('div', { class: 'f-cabecera-extra', 'data-persona-estado': '' }, [chip, llenar]));
    if (m.aviso || !m.editable) s.appendChild(nodo('p', { class: 'f-aviso', 'data-aviso-persona': '' }, [icono('info'), nodo('span', {}, [m.aviso || 'Estos datos no se pueden completar desde la ficha.'])]));
    var al = estado.avisoLlenar;
    if (al) {
      s.appendChild(nodo('p', { class: 'f-aviso f-aviso-llenar', 'data-aviso-llenar': '', 'data-tono': al.tono }, [
        icono(al.tono === 'bloqueo' ? 'alerta' : al.tono === 'ok' ? 'ok' : 'info'), nodo('span', {}, [al.texto]),
      ]));
    }
    var dl = nodo('dl', { class: 'f-filas' });
    m.campos.forEach(function (c) { filaPersona(dl, m, c, c.etiqueta); });
    s.appendChild(dl);
    return s;
  }

  function filaPersona(dl, m, c, etiquetaVisible) {
    var falta = vacio(c);
    var editable = editableCampo(m, c);
    var editando = editable && estado.edicion && estado.edicion.clave === c.clave;
    var tipoDoc = tipoDocumentoDe(m, c);
    var tono = falta ? (c.obligatorio ? 'bloqueo' : 'pendiente') : 'ok';
    var sr = falta ? (c.obligatorio ? 'Falta (obligatorio): ' : 'Falta: ') : 'Completo: ';
    var dt = nodo('dt', {}, [
      nodo('span', { class: 'f-marca-dato', 'data-tono': tono }, [icono(falta ? 'falta' : 'ok')]),
      nodo('span', {}, [nodo('span', { class: 'f-sr' }, [sr + (etiquetaVisible !== c.etiqueta ? c.etiqueta : '')]), etiquetaVisible !== c.etiqueta ? nodo('span', { 'aria-hidden': 'true' }, [etiquetaVisible]) : c.etiqueta]),
    ]);
    var hijos;
    var conOtro = editable && !editando && estado.edicion && estado.edicion.claves.indexOf(c.clave) >= 0;
    if (editando) {
      hijos = editor(c, tipoDoc);
    } else if (conOtro) {
      var principal = campoEn(m, estado.edicion.clave);
      hijos = [vacioTexto('Se completa junto con ' + (principal ? principal.etiqueta : 'el otro dato'))];
    } else if (falta) {
      hijos = [nodo('div', { class: 'f-linea f-linea-falta' }, [
        editable
          ? boton('f-texto-boton', ['Completar'], function () { abrirEdicion(c); }, { 'aria-label': 'Completar ' + c.etiqueta, 'data-completar': c.clave, 'data-foco': 'editar:' + c.clave })
          : vacioTexto('Falta'),
        c.obligatorio ? nodo('span', { class: 'f-obligatorio', 'aria-hidden': 'true' }, ['obligatorio']) : null,
      ])];
      // lo que la IA encontró y no pasó la validación, con el motivo (nunca el valor).
      var motivo = estado.avisoLlenar && estado.avisoLlenar.revisar && estado.avisoLlenar.revisar[c.clave];
      if (motivo) hijos.push(nodo('div', { class: 'f-meta f-revisar', 'data-revisar': c.clave }, ['Revisa: ' + motivo]));
    } else {
      var visible = mostrarCampo(c, tipoDoc);
      var nodos = c.clave === 'correo' ? cortable(visible) : null;
      // LLENAR-IA-9NOV: clic en el dato = editarlo (si se puede; si no, copiarlo, como antes) y, al lado, copiar siempre a la vista.
      hijos = [nodo('div', { class: 'f-linea' }, [
        editable ? valorEditable(c, visible, nodos) : valorCopiable(visible, copiaCampo(c), c.etiqueta, 'valor:' + c.clave, nodos),
        botonCopiarDato(c),
      ])];
      if (c.clave === 'celular' && c.fuente === 'whatsapp') hijos.push(nodo('div', { class: 'f-meta', 'data-fuente-celular': '' }, ['Número de WhatsApp']));
      if (c.clave === 'fecha_nacimiento') {
        var n = nacimiento(c.valor);
        var edad = typeof c.edad === 'number' ? c.edad : n ? edadDe(n) : null;
        var cumple = typeof c.cumpleMes === 'boolean' ? c.cumpleMes : !!(n && hoy().mes === n.mes);
        var avisos = [];
        if (cumple) avisos.push(estadoEnLinea('Cumpleaños este mes', 'info'));
        if (avisos.length) hijos.push(nodo('div', { class: 'f-estados', 'data-avisos-nacimiento': '' }, avisos));
      }
    }
    dl.appendChild(dt);
    dl.appendChild(nodo('dd', { 'data-persona': c.clave, 'data-estado': falta ? 'falta' : 'ok', class: editando ? 'f-editando' : null }, hijos));
  }

  // ───────────────────────────── etapa y temperatura ─────────────────────────────

  /** Guarda la etapa o la temperatura y repinta con la ficha que devuelve el CRM; un error queda bajo su fila. */
  function cambiarCliente(campo, url, cuerpo, exito) {
    if (estado.cambiando || estado.fase !== 'lista') return;
    var clave = estado.clave;
    estado.cambiando = campo;
    estado.errorCliente = null;
    estado.foco = campo === 'etapa' ? 'etapa' : 'temperatura:' + (cuerpo.nivel || '');
    var numero = ++estado.pedido;
    repintar();
    patchFicha(url, Object.assign({ conversacion: Number(estado.conversacion) }, cuerpo)).then(function (r) {
      if (detenido || estado.clave !== clave) return;
      estado.cambiando = null;
      if (numero !== estado.pedido) { repintar(); return; }
      if (r.ok && r.ficha && r.ficha.activo === true) {
        estado.datos = r.ficha;
        estado.leidaEn = Date.now();
        repintar();
        anunciar(exito);
        return;
      }
      if (r.ok) {
        estado.fase = 'apagada';
        estado.datos = null;
        repintar();
        return;
      }
      var e = r.errores || {};
      var texto = e[campo] || e.general || (r.codigo === 409 || r.codigo === 422 ? String(r.mensaje) : 'No se pudo guardar: ' + r.mensaje + '.');
      estado.errorCliente = { campo: campo, texto: String(texto) };
      repintar();
      anunciar('No se guardó la ' + (campo === 'etapa' ? 'etapa' : 'temperatura') + ': ' + estado.errorCliente.texto);
      // Otra persona la movió: se relee la ficha para enseñar dónde está ahora (el error se queda a la vista).
      if (r.codigo === 409) cargar(true);
    });
  }

  function errorDe(campo) {
    var e = estado.errorCliente;
    return e && e.campo === campo ? nodo('p', { class: 'f-error', id: 'negocio-ficha-error-' + campo, 'data-error-cliente': campo }, [e.texto]) : null;
  }

  function filaEtapa(dl, f, etapas) {
    var ed = f.editar && f.editar.etapa;
    var desde = etapas.length && etapas[0].desde ? meta('Desde ' + fechaSola(etapas[0].desde)) : null;
    // En otro pipeline (no el estandarizado): solo lectura. La ficha no la saca de allí (el CRM tampoco: 422); se mueve
    // desde el panel Pipeline.
    if (ed && ed.enOtroPipeline) {
      fila(dl, 'Etapa', etapas.length
        ? [nodo('div', { 'data-otro-pipeline': '' }, ['Ahora: ' + etapas[0].pipeline + ' › ' + etapas[0].etapa]), desde]
        : [vacioTexto('En otro pipeline')]);
      return;
    }
    if (!ed || !Array.isArray(ed.etapas) || !ed.etapas.length) {
      var lineas = etapas.length
        ? etapas.map(function (x) { return nodo('div', {}, [x.pipeline + ' › ' + x.etapa, x.desde ? nodo('span', { class: 'f-meta' }, [' · desde ' + fechaSola(x.desde)]) : null]); })
        : [vacioTexto('Sin pipeline')];
      // Corrección (c) de la auditoría: un lead de una bandeja que el CRM no gestiona (la 6) no se
      // edita aquí; el CRM dice por qué y se enseña bajo la etapa.
      if (!f.editar && typeof f.motivoNoEditable === 'string' && f.motivoNoEditable) {
        lineas.push(nodo('div', { class: 'f-meta', 'data-no-editable': '' }, [f.motivoNoEditable]));
      }
      fila(dl, 'Etapa', lineas);
      return;
    }
    var guardando = estado.cambiando === 'etapa';
    var conError = estado.errorCliente && estado.errorCliente.campo === 'etapa';
    // QA (#28): a lo ancho del panel (la etiqueta arriba) y con el desplegable propio (`.negocio-select` de
    // cargador.js), no el `select` del sistema de 160 px que cortaba «Pendiente seguimiento diario».
    var control = desplegable({
      opciones: ed.etapas.map(function (e) { return { valor: String(e.id), texto: String(e.nombre) }; }),
      valor: ed.actualId ? String(ed.actualId) : '',
      vacio: 'Sin etapa: elige una',
      etiqueta: 'Etapa en ' + ed.pipeline,
      atributos: {
        class: 'negocio-select f-etapa', 'data-etapa': '', 'data-foco': 'etapa', disabled: guardando,
        'aria-invalid': conError ? 'true' : null, 'aria-describedby': conError ? 'negocio-ficha-error-etapa' : null,
      },
      alElegir: function (elegida) {
        if (!elegida || elegida === ed.actualId) return;
        var nombre = (ed.etapas.filter(function (e) { return String(e.id) === elegida; })[0] || {}).nombre || '';
        cambiarCliente('etapa', API_ETAPA, { etapaId: elegida, desdeEtapaId: ed.actualId || null }, 'Etapa cambiada a ' + nombre + '.');
      },
    });
    fila(dl, 'Etapa', [control, guardando ? meta('Guardando…') : (ed.actualId ? desde : null), errorDe('etapa')], null, true);
  }

  /**
   * QA (#28): un desplegable accesible con el aspecto común de cargador.js (patrón «combobox de solo
   * selección» de WAI-ARIA: el foco se queda en el botón y la opción activa va en `aria-activedescendant`). Teclado:
   * flechas, Inicio y Fin para moverse (abren la lista si está cerrada), Enter o Espacio eligen, Esc y Tab cierran sin
   * cambiar nada, y una letra salta a la primera opción que empieza por ella. Ninguna tecla llega a los atajos de
   * Chatwoot. Abierto o cerrado sobrevive al repintado (`estado.desplegable`). El botón lleva `data-valor` con lo elegido.
   */
  var contadorDesplegable = 0;
  function desplegable(o) {
    var id = 'negocio-desplegable-' + (++contadorDesplegable);
    var clave = o.atributos['data-foco'] || id;
    var actual = o.opciones.filter(function (x) { return x.valor === o.valor; })[0] || null;
    var boton = nodo('button', Object.assign({}, o.atributos, {
      type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': id + '-lista',
      'aria-label': o.etiqueta, 'data-valor': o.valor || '', title: actual ? actual.texto : o.vacio,
    }), [actual ? actual.texto : o.vacio]);
    var lista = nodo('ul', { class: 'negocio-opciones', role: 'listbox', id: id + '-lista', 'aria-label': o.etiqueta, hidden: true, 'data-opciones': '' },
      o.opciones.map(function (x, i) {
        return nodo('li', { class: 'negocio-opcion', role: 'option', id: id + '-' + i, 'data-valor': x.valor, 'aria-selected': x.valor === o.valor ? 'true' : 'false' }, [x.texto]);
      }));
    var caja = nodo('div', { class: 'negocio-desplegable', 'data-desplegable': clave }, [boton, lista]);
    var opciones = Array.prototype.slice.call(lista.children);
    var activo = -1;
    var fuera = function (ev) {
      if (!caja.isConnected) { document.removeEventListener('mousedown', fuera, true); return; } // repintado: ya hay otro
      if (!caja.contains(ev.target)) cerrar();
    };
    function marcarActivo(i) {
      if (!opciones.length) return;
      activo = Math.max(0, Math.min(opciones.length - 1, i));
      opciones.forEach(function (li, k) { if (k === activo) li.setAttribute('data-activa', ''); else li.removeAttribute('data-activa'); });
      boton.setAttribute('aria-activedescendant', opciones[activo].id);
      var li = opciones[activo];
      if (li.scrollIntoView && lista.scrollHeight > lista.clientHeight) li.scrollIntoView({ block: 'nearest' });
    }
    function abrir(i) {
      if (boton.disabled || !opciones.length) return;
      lista.hidden = false;
      boton.setAttribute('aria-expanded', 'true');
      estado.desplegable = clave;
      var elegida = o.opciones.map(function (x) { return x.valor; }).indexOf(o.valor);
      marcarActivo(typeof i === 'number' ? i : elegida >= 0 ? elegida : 0);
      document.addEventListener('mousedown', fuera, true);
    }
    function cerrar() {
      lista.hidden = true;
      boton.setAttribute('aria-expanded', 'false');
      boton.removeAttribute('aria-activedescendant');
      if (estado.desplegable === clave) estado.desplegable = null;
      document.removeEventListener('mousedown', fuera, true);
    }
    function elegir(i) {
      var x = o.opciones[i];
      cerrar();
      if (x) o.alElegir(x.valor);
    }
    boton.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (lista.hidden) abrir(); else cerrar();
    });
    lista.addEventListener('mousedown', function (ev) { ev.preventDefault(); }); // el foco se queda en el botón
    lista.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var li = ev.target && ev.target.closest ? ev.target.closest('[role="option"]') : null;
      if (li) elegir(opciones.indexOf(li));
    });
    boton.addEventListener('keydown', function (ev) {
      ev.stopPropagation(); // que Chatwoot no reciba las teclas (sus atajos)
      var abierta = !lista.hidden;
      var k = ev.key;
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
        ev.preventDefault();
        if (!abierta) { abrir(k === 'Home' ? 0 : k === 'End' ? opciones.length - 1 : undefined); return; }
        marcarActivo(k === 'Home' ? 0 : k === 'End' ? opciones.length - 1 : activo + (k === 'ArrowDown' ? 1 : -1));
      } else if (k === 'Enter' || k === ' ') {
        ev.preventDefault();
        if (abierta) elegir(activo); else abrir();
      } else if (k === 'Escape') {
        if (abierta) { ev.preventDefault(); cerrar(); }
      } else if (k === 'Tab') {
        if (abierta) cerrar();
      } else if (k && k.length === 1 && /\S/.test(k)) {
        var letra = normal(k);
        var desde = abierta ? activo + 1 : 0;
        for (var n = 0; n < opciones.length; n++) {
          var i = (desde + n) % opciones.length;
          if (normal(o.opciones[i].texto).indexOf(letra) === 0) {
            if (!abierta) abrir(i); else marcarActivo(i);
            break;
          }
        }
      }
    });
    if (estado.desplegable === clave && !boton.disabled) abrir();
    return caja;
  }

  function filaTemperatura(dl, f, temp) {
    var puede = f.editar && f.editar.temperatura === true;
    var fijada = f.temperaturaFijada;
    var actual = temp ? estadoEnLinea(temp[0], temp[1]) : vacioTexto('Sin dato');
    if (!puede) {
      fila(dl, 'Temperatura', [actual, fijada ? meta('Fijada por ' + (fijada.por || 'una asesora') + ', ' + fechaSola(fijada.en)) : null]);
      return;
    }
    var guardando = estado.cambiando === 'temperatura';
    var grupo = nodo('div', { class: 'f-segmentos', role: 'group', 'aria-label': 'Fijar la temperatura', 'data-temperaturas': '' },
      ['frio', 'tibio', 'caliente'].map(function (n) {
        var marcado = !!fijada && f.temperatura === n;
        return boton('f-segmento', [TEMPERATURA[n][0]], function () {
          if (estado.cambiando || marcado) return;
          cambiarCliente('temperatura', API_TEMPERATURA, { nivel: n }, 'Temperatura fijada: ' + TEMPERATURA[n][0] + '.');
        }, {
          'aria-pressed': marcado ? 'true' : 'false', 'aria-disabled': guardando ? 'true' : null, 'data-temperatura': n, 'data-foco': 'temperatura:' + n,
          title: 'Fijarla en ' + TEMPERATURA[n][0].toLowerCase() + ' (el cálculo automático no la cambia)',
        });
      }));
    var linea = nodo('div', { class: 'f-linea' }, [actual]);
    var detalle = fijada
      ? nodo('div', { class: 'f-meta', 'data-fijada': '' }, [
        'Fijada por ' + (fijada.por || 'una asesora') + ', ' + fechaSola(fijada.en) + ' · ',
        boton('f-texto-boton f-pequeno', ['Volver a automática'], function () {
          if (estado.cambiando) return;
          cambiarCliente('temperatura', API_TEMPERATURA, { nivel: 'automatica' }, 'Temperatura automática otra vez.');
        }, { 'data-automatica': '', 'data-foco': 'temperatura:automatica', 'aria-disabled': guardando ? 'true' : null }),
      ])
      : meta('Automática (la calcula el CRM)');
    fila(dl, 'Temperatura', [linea, grupo, guardando ? meta('Guardando…') : detalle, errorDe('temperatura')]);
  }

  /**
   * («quita esto de la vista»): en «Cliente» ya no se ven la temperatura (ni en el
   * resumen plegado), «Datos personales», «Autorización comercial» ni «Abrir la ficha en el CRM». Quedan la etapa, lo que
   * ya dio según la IA, las citas y las notas. El CRM los sigue mandando: con `window.NEGOCIO_FICHA_CLIENTE_COMPLETA = true`
   * se vuelven a ver (lo usan las pruebas de la temperatura editable).
   */
  function clienteCompleto() {
    return window.NEGOCIO_FICHA_CLIENTE_COMPLETA === true;
  }

  // ───────────────────────────── F5: otras conversaciones de la misma persona ─────────────────────────────

  /**
   * F5 («hay chats viejos que no muestran bien el historial anterior y el actual»): la línea 300 abre una
   * conversación nueva cuando el cliente vuelve tras una resuelta, y la misma persona puede tener chats en otra línea.
   * El bloque nativo «Conversaciones anteriores» queda al final del panel, debajo de toda la ficha; aquí se listan arriba,
   * con su línea, su fecha y su estado, y cada una se abre con un clic. Con la sesión de quien mira (Chatwoot solo da lo
   * que ella puede ver) y una vez por persona y minuto.
   */
  var ESTADOS_CONV = { open: 'Abierta', pending: 'La lleva la IA', resolved: 'Resuelta', snoozed: 'Pospuesta' };
  var HISTORIAL_MS = 60 * 1000;
  var bandejasNombre = { cuenta: null, mapa: null, promesa: null };

  function chatwootGet(ruta) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = { 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' };
    return fetch(ruta, { method: 'GET', headers: h, credentials: 'same-origin' }).then(leer).then(function (r) {
      if (!r.ok) throw new Error('error ' + r.codigo);
      return r.cuerpo;
    });
  }

  function nombresDeBandejas(cuenta) {
    if (bandejasNombre.cuenta === cuenta && bandejasNombre.promesa) return bandejasNombre.promesa;
    bandejasNombre.cuenta = cuenta;
    bandejasNombre.promesa = chatwootGet('/api/v1/accounts/' + cuenta + '/inboxes').then(function (j) {
      var mapa = {};
      (Array.isArray(j.payload) ? j.payload : []).forEach(function (b) { if (b && b.id) mapa[b.id] = String(b.name || ''); });
      return mapa;
    }, function () { bandejasNombre.promesa = null; return {}; });
    return bandejasNombre.promesa;
  }

  function cargarHistorial(c, f) {
    var contacto = f && f.contacto && Number(f.contacto.id);
    if (!contacto || !(contacto > 0)) { estado.historial = null; return; }
    var clave = c.cuenta + '/' + contacto;
    var h = estado.historial;
    if (h && h.contacto === clave && (h.fase === 'cargando' || Date.now() - h.en < HISTORIAL_MS)) return;
    estado.historial = { contacto: clave, lista: h && h.contacto === clave ? h.lista : [], fase: 'cargando', en: Date.now() };
    Promise.all([
      chatwootGet('/api/v1/accounts/' + c.cuenta + '/contacts/' + contacto + '/conversations'),
      nombresDeBandejas(c.cuenta),
    ]).then(function (r) {
      var lista = Array.isArray(r[0].payload) ? r[0].payload : [];
      if (!estado.historial || estado.historial.contacto !== clave) return;
      estado.historial = {
        contacto: clave, fase: 'lista', en: Date.now(),
        lista: lista.map(function (x) {
          return { id: Number(x.id), bandeja: r[1][x.inbox_id] || '', estado: String(x.status || ''), ultima: Number(x.last_activity_at || x.timestamp || 0) };
        }).filter(function (x) { return x.id > 0; }).sort(function (a, b) { return b.ultima - a.ultima; }),
      };
      estado.version++;
      asegurar();
    }, function (err) {
      if (!estado.historial || estado.historial.contacto !== clave) return;
      estado.historial.fase = 'error';
      log('no se pudieron leer las otras conversaciones: ' + err.message);
    });
  }

  /** Abre otra conversación sin recargar (el $router de Chatwoot); si no está, el enlace normal. */
  function abrirConversacion(ev, ruta) {
    try {
      var app = document.querySelector('#app');
      var r = app && app.__vue_app__ && app.__vue_app__.config.globalProperties.$router;
      if (r && typeof r.push === 'function') { ev.preventDefault(); r.push(ruta); }
    } catch (e) { /* el enlace normal */ }
  }

  /** Las otras conversaciones de la persona de la ficha a la vista, ya leídas; `null` si aún no (o no se pudieron leer). */
  function otrasConversaciones() {
    var c = conversacionActual();
    var h = estado.historial;
    var f = estado.fase === 'lista' ? estado.datos : null;
    var contacto = f && f.contacto && Number(f.contacto.id);
    if (!c || !h || h.fase !== 'lista' || !contacto || h.contacto !== c.cuenta + '/' + contacto) return null;
    return h.lista.filter(function (x) { return String(x.id) !== String(c.id); });
  }

  function seccionHistorial() {
    var c = conversacionActual();
    var otras = otrasConversaciones();
    if (!c || !otras || !otras.length) return null;
    // #29: el mismo nombre que el bloque nativo (que se oculta mientras esta lista las tenga todas).
    var s = seccion('historial', 'Conversaciones anteriores (' + otras.length + ')');
    s.appendChild(nodo('ul', { class: 'f-historial', 'data-historial': '' }, otras.slice(0, HISTORIAL_MAX).map(function (x) {
      var ruta = '/app/accounts/' + c.cuenta + '/conversations/' + x.id;
      var a = nodo('a', { href: ruta, 'data-conversacion': String(x.id), title: 'Abrir esta conversación' }, [
        nodo('span', { 'data-linea': '' }, [x.bandeja || 'Conversación']),
        nodo('span', { 'data-estado-conv': '' }, [ESTADOS_CONV[x.estado] || x.estado]),
        nodo('span', { 'data-cuando': '' }, [x.ultima ? 'Último mensaje ' + fechaHora(new Date(x.ultima * 1000).toISOString()) : '']),
      ]);
      a.addEventListener('click', function (ev) { abrirConversacion(ev, ruta); });
      return nodo('li', {}, [a]);
    })));
    if (otras.length > HISTORIAL_MAX) s.appendChild(nodo('p', { class: 'f-meta' }, ['Y ' + (otras.length - HISTORIAL_MAX) + ' más en «Conversaciones anteriores», al final del panel.']));
    return s;
  }

  // ─────────────────────────────: posible mismo contacto ─────────────────────────────

  /**
   * quien escribe por WhatsApp con su usuario (sin número) llega como un contacto nuevo aunque ya
   * hubiera escrito con su teléfono, y su historial queda partido en dos. Nunca se une a ciegas: si hay otro contacto con
   * el MISMO nombre (sin tildes ni mayúsculas, de dos palabras o más) o el mismo @usuario, y uno tiene teléfono y el otro
   * no, la ficha lo enseña como «Posible mismo contacto» con «Unir», que pide confirmación y llama a la unión de
   * contactos de Chatwoot (`POST …/actions/contact_merge`) con la sesión de quien pulsa: queda el contacto con teléfono y
   * se le pasan las conversaciones del otro. Una búsqueda por persona cada 10 minutos.
   */
  var DUPLICADOS_MS = 10 * 60 * 1000;
  function comparable(t) {
    return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9@._ -]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function usuarioDe(x) {
    var a = (x && x.additional_attributes) || {};
    var p = a.social_profiles || {};
    return String(a.social_whatsapp_user_name || a.social_instagram_user_name || p.instagram || p.facebook || '').replace(/^@/, '').toLowerCase();
  }

  function buscarDuplicados(c, f) {
    var yo = f && f.contacto;
    var id = yo && Number(yo.id);
    if (!id || !(id > 0)) { estado.duplicados = null; return; }
    var clave = c.cuenta + '/' + id;
    var d = estado.duplicados;
    if (d && d.contacto === clave && (d.fase === 'cargando' || d.uniendo || Date.now() - d.en < DUPLICADOS_MS)) return;
    var nombre = comparable(yo.nombre);
    var usuario = String(yo.usuario || '').replace(/^@/, '').toLowerCase();
    var nombreUtil = nombre.split(' ').length >= 2 && !NO_ES_NOMBRE.test(String(yo.nombre || '').trim());
    if (!nombreUtil && !usuario) { estado.duplicados = null; return; }
    var conTelefono = !!yo.telefono && !esLlaveInterna(yo.telefono);
    estado.duplicados = { contacto: clave, lista: [], fase: 'cargando', en: Date.now(), confirmar: null, uniendo: false, aviso: null };
    var q = nombreUtil ? String(yo.nombre).trim() : usuario;
    chatwootGet('/api/v1/accounts/' + c.cuenta + '/contacts/search?q=' + encodeURIComponent(q) + '&include_contact_inboxes=false').then(function (j) {
      if (!estado.duplicados || estado.duplicados.contacto !== clave) return;
      var lista = (Array.isArray(j.payload) ? j.payload : []).filter(function (x) {
        if (!x || Number(x.id) === id) return false;
        var tel = !!x.phone_number;
        if (tel === conTelefono) return false; // solo el caso partido: uno con teléfono y otro sin
        var mismoNombre = nombreUtil && comparable(x.name) === nombre;
        var mismoUsuario = !!usuario && usuarioDe(x) === usuario;
        return mismoNombre || mismoUsuario;
      }).slice(0, 3).map(function (x) {
        return { id: Number(x.id), nombre: String(x.name || ''), telefono: x.phone_number ? String(x.phone_number) : '', usuario: usuarioDe(x) };
      });
      estado.duplicados.lista = lista;
      estado.duplicados.fase = 'lista';
      estado.version++;
      asegurar();
    }, function (err) {
      if (!estado.duplicados || estado.duplicados.contacto !== clave) return;
      estado.duplicados.fase = 'error';
      log('no se pudo buscar si es el mismo contacto: ' + err.message);
    });
  }

  function unirContactos(c, yo, otro) {
    var d = estado.duplicados;
    if (!d || d.uniendo) return;
    var s = sesion();
    if (!s) return;
    // Se queda el que tiene teléfono (el de siempre, con su ficha del CRM); el otro se le une.
    var base = yo.telefono ? Number(yo.id) : otro.id;
    var unido = base === otro.id ? Number(yo.id) : otro.id;
    d.uniendo = true;
    d.aviso = null;
    estado.version++;
    asegurar();
    var h = { 'Content-Type': 'application/json', 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' };
    fetch('/api/v1/accounts/' + c.cuenta + '/actions/contact_merge', {
      method: 'POST', headers: h, credentials: 'same-origin', body: JSON.stringify({ base_contact_id: base, mergee_contact_id: unido }),
    }).then(leer).then(function (r) {
      d.uniendo = false;
      d.confirmar = null;
      if (!r.ok) {
        d.aviso = r.codigo === 401 || r.codigo === 403 ? 'Tu usuario de Chatwoot no puede unir contactos: pídeselo a quien administra Chatwoot.' : 'No se pudieron unir (' + r.codigo + '). Inténtalo otra vez.';
        estado.version++;
        asegurar();
        return;
      }
      d.lista = d.lista.filter(function (x) { return x.id !== otro.id; });
      d.aviso = 'Listo: quedó un solo contacto con las conversaciones de los dos.';
      anunciar(d.aviso);
      estado.historial = null;
      cargar(true);
    }, function () {
      d.uniendo = false;
      d.aviso = 'Chatwoot no respondió. Inténtalo otra vez.';
      estado.version++;
      asegurar();
    });
  }

  function seccionDuplicados(f) {
    var c = conversacionActual();
    var d = estado.duplicados;
    if (!c || !d || (d.fase !== 'lista' && !d.aviso) || (!d.lista.length && !d.aviso)) return null;
    var yo = f.contacto || {};
    var s = seccion('duplicados', 'Posible mismo contacto');
    if (d.lista.length) {
      s.appendChild(nodo('p', { class: 'f-meta' }, ['Hay otro contacto con el mismo nombre: puede ser esta persona escribiendo con y sin su número. Si es la misma, únelos y su historial queda junto.']));
    }
    d.lista.forEach(function (x) {
      var datos = [x.nombre || 'Sin nombre', x.telefono ? legible('celular', x.telefono) : (x.usuario ? '@' + x.usuario : 'sin número')].join(' · ');
      var fila = nodo('div', { class: 'f-duplicado', 'data-duplicado': String(x.id) }, [nodo('span', { class: 'f-duplicado-datos' }, [datos])]);
      if (d.confirmar === x.id) {
        fila.appendChild(nodo('p', { class: 'f-meta' }, ['Se juntan en el contacto con teléfono las conversaciones de los dos. No se puede deshacer.']));
        fila.appendChild(nodo('div', { class: 'f-duplicado-acciones' }, [
          boton('f-boton', [d.uniendo ? 'Uniendo…' : 'Sí, unir'], function () { unirContactos(c, yo, x); }, { 'data-unir-si': '', disabled: d.uniendo }),
          boton('f-boton', ['Cancelar'], function () { d.confirmar = null; estado.version++; asegurar(); }, { 'data-unir-no': '', disabled: d.uniendo }),
        ]));
      } else {
        fila.appendChild(boton('f-boton', ['Unir'], function () { d.confirmar = x.id; d.aviso = null; estado.version++; asegurar(); }, { 'data-unir': '' }));
      }
      s.appendChild(fila);
    });
    if (d.aviso) s.appendChild(nodo('p', { class: 'f-meta', role: 'status', 'data-aviso-unir': '' }, [d.aviso]));
    return s;
  }

  // ───────────────────────────── seguimiento ─────────────────────────────
  //
  // Tareas con fecha y llamadas (`f.seguimiento`): las tareas pendientes de la persona con «Hecha», «Registrar llamada»
  // (contestó, no contestó, volver a llamar con su día, agendó, no le interesa, y una nota corta) y «Nueva tarea» (qué
  // hacer y el día). Se registran a nombre del usuario del CRM vinculado a quien mira; si no puede, se dice por qué.
  // `POST …/ficha/llamada` `{conversacion, resultado, nota, volverEl}`, `POST …/ficha/tarea` `{conversacion, titulo,
  // fecha}` y `PATCH …/ficha/tarea` `{conversacion, tareaId, estado}`, todos con la sesión de Chatwoot; devuelven la ficha.

  function sumarUnDia(fecha) {
    var d = new Date(fecha + 'T12:00:00Z');
    if (isNaN(d.getTime())) return fecha;
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  /** «Vencida 25 nov · Llamar · Dayana», «Hoy · 10:30 · Volver a llamar · Cualquiera del equipo». */
  function textoTarea(t) {
    var h = hoyIso();
    var dia = t.fecha === h ? 'Hoy' : t.fecha === sumarUnDia(h) ? 'Mañana' : fechaSola(t.fecha + 'T17:00:00Z');
    return [t.vencida ? 'Vencida ' + dia : dia, t.hora || '', t.titulo, t.responsable || 'Cualquiera del equipo'].filter(Boolean).join(' · ');
  }

  /** Guarda una llamada o una tarea y repinta con la ficha que devuelve el CRM; el error queda en el bloque. */
  function enviarSeguimiento(url, metodo, cuerpo, exito, alTerminar) {
    if (estado.guardandoSeg || estado.fase !== 'lista') return;
    var clave = estado.clave;
    estado.guardandoSeg = true;
    estado.avisoSeg = null;
    var numero = ++estado.pedido;
    repintar();
    enviarFicha(url, metodo, Object.assign({ conversacion: Number(estado.conversacion) }, cuerpo)).then(function (r) {
      if (detenido || estado.clave !== clave) return;
      estado.guardandoSeg = false;
      if (r.ok && r.ficha && r.ficha.activo === true) {
        if (alTerminar) alTerminar();
        if (numero === estado.pedido) {
          estado.datos = r.ficha;
          estado.leidaEn = Date.now();
        }
        estado.avisoSeg = { texto: exito, tono: 'ok' };
        repintar();
        anunciar(exito);
        return;
      }
      if (r.ok) {
        estado.fase = 'apagada';
        estado.datos = null;
        repintar();
        return;
      }
      var e = r.errores || {};
      var texto = String(e.general || (r.codigo === 422 || r.codigo === 404 ? r.mensaje : 'No se pudo guardar: ' + r.mensaje + '.'));
      estado.avisoSeg = { texto: texto, tono: 'error' };
      repintar();
      anunciar(texto);
    });
  }

  /** Un campo de texto que guarda lo escrito en `destino[clave]` sin repintar (no pierde el foco al escribir). */
  function entradaSeg(tipo, destino, clave, etiqueta, extra) {
    var e = nodo('input', Object.assign({ type: tipo, class: 'f-entrada', 'aria-label': etiqueta, value: destino[clave] || '', 'data-foco': 'seg:' + clave }, extra || {}));
    e.value = destino[clave] || '';
    e.addEventListener('input', function () { destino[clave] = e.value; });
    return e;
  }

  function formularioLlamada() {
    var l = estado.llamada;
    var ocupado = estado.guardandoSeg ? 'true' : null;
    var hijos = [
      nodo('div', { class: 'f-segmentos', role: 'group', 'aria-label': 'Resultado de la llamada', 'data-resultados': '' }, RESULTADOS_LLAMADA.map(function (r) {
        return boton('f-segmento', [GESTION[r]], function () {
          l.resultado = r;
          if (r === 'volver_a_llamar' && !l.volverEl) l.volverEl = sumarUnDia(hoyIso());
          estado.foco = 'resultado:' + r;
          repintar();
        }, { 'aria-pressed': l.resultado === r ? 'true' : 'false', 'data-resultado': r, 'data-foco': 'resultado:' + r });
      })),
    ];
    if (l.resultado === 'volver_a_llamar') hijos.push(entradaSeg('date', l, 'volverEl', '¿Qué día hay que volver a llamar?', { min: hoyIso(), 'data-volver-el': '' }));
    hijos.push(entradaSeg('text', l, 'nota', 'Nota corta (opcional)', { maxlength: 300, placeholder: 'Nota corta (opcional)', 'data-nota': '' }));
    hijos.push(boton('f-boton', [estado.guardandoSeg ? 'Guardando…' : 'Registrar'], function () {
      if (estado.guardandoSeg) return;
      if (!l.resultado) {
        estado.avisoSeg = { texto: 'Elige cómo salió la llamada.', tono: 'error' };
        repintar();
        return;
      }
      var cuerpo = { resultado: l.resultado, nota: (l.nota || '').trim() || null };
      if (l.resultado === 'volver_a_llamar') cuerpo.volverEl = l.volverEl || null;
      enviarSeguimiento(API_LLAMADA, 'POST', cuerpo, l.resultado === 'volver_a_llamar' ? 'Llamada registrada y tarea creada.' : 'Llamada registrada.', function () { estado.llamada = null; });
    }, { 'data-registrar-llamada': '', 'aria-disabled': ocupado }));
    hijos.push(boton('f-texto-boton f-pequeno', ['Cancelar'], function () { estado.llamada = null; estado.avisoSeg = null; repintar(); }));
    return nodo('div', { class: 'f-seg-form', 'data-form-llamada': '' }, hijos);
  }

  function formularioTarea() {
    var t = estado.tareaNueva;
    return nodo('div', { class: 'f-seg-form', 'data-form-tarea': '' }, [
      entradaSeg('text', t, 'titulo', 'Qué hay que hacer', { maxlength: 160, placeholder: 'Qué hay que hacer', 'data-titulo': '' }),
      entradaSeg('date', t, 'fecha', 'Día', { min: hoyIso(), 'data-fecha': '' }),
      boton('f-boton', [estado.guardandoSeg ? 'Guardando…' : 'Guardar'], function () {
        if (estado.guardandoSeg) return;
        enviarSeguimiento(API_TAREA, 'POST', { titulo: (t.titulo || '').trim(), fecha: t.fecha || '' }, 'Tarea guardada.', function () { estado.tareaNueva = null; });
      }, { 'data-guardar-tarea': '', 'aria-disabled': estado.guardandoSeg ? 'true' : null }),
      boton('f-texto-boton f-pequeno', ['Cancelar'], function () { estado.tareaNueva = null; estado.avisoSeg = null; repintar(); }),
    ]);
  }

  function bloqueSeguimiento(f) {
    var s = f.seguimiento;
    if (!s) return null;
    var tareas = Array.isArray(s.tareas) ? s.tareas : [];
    var hijos = [nodo('div', { class: 'f-bloque-titulo' }, ['Tareas y llamadas'])];
    hijos.push(tareas.length
      ? nodo('ul', { class: 'f-lista', 'data-tareas': '' }, tareas.map(function (t) {
        return nodo('li', { class: 'f-tarea', 'data-tarea': t.id, 'data-vencida': t.vencida ? '' : null }, [
          nodo('span', {}, [textoTarea(t)]),
          s.puede ? boton('f-texto-boton f-pequeno', ['Hecha'], function () {
            enviarSeguimiento(API_TAREA, 'PATCH', { tareaId: t.id, estado: 'hecha' }, 'Tarea hecha.');
          }, { 'data-hecha': t.id, 'aria-label': 'Marcar hecha: ' + t.titulo, 'aria-disabled': estado.guardandoSeg ? 'true' : null }) : null,
        ]);
      }))
      : meta('Sin tareas pendientes.'));
    if (s.puede) {
      if (estado.llamada) hijos.push(formularioLlamada());
      if (estado.tareaNueva) hijos.push(formularioTarea());
      if (!estado.llamada && !estado.tareaNueva) {
        hijos.push(nodo('div', { class: 'f-seg-form' }, [
          boton('f-boton', ['Registrar llamada'], function () {
            estado.llamada = { resultado: null, nota: '', volverEl: '' };
            estado.avisoSeg = null;
            estado.foco = 'resultado:contesto';
            repintar();
          }, { 'data-abrir-llamada': '' }),
          boton('f-boton', ['Nueva tarea'], function () {
            estado.tareaNueva = { titulo: 'Volver a llamar', fecha: sumarUnDia(hoyIso()) };
            estado.avisoSeg = null;
            estado.foco = 'seg:titulo';
            repintar();
          }, { 'data-abrir-tarea': '' }),
        ]));
      }
    } else if (s.motivo) {
      hijos.push(meta(String(s.motivo)));
    }
    if (estado.avisoSeg) {
      hijos.push(nodo('p', { class: estado.avisoSeg.tono === 'error' ? 'f-error' : 'f-meta', role: estado.avisoSeg.tono === 'error' ? 'alert' : null, 'data-aviso-seg': '' }, [estado.avisoSeg.texto]));
    }
    return nodo('div', { class: 'f-bloque', 'data-bloque': 'seguimiento' }, hijos);
  }

  // ───────────────────────────── enviar documento ─────────────────────────────

  /** «29 de noviembre a las 3:40 p. m.» en hora del negocio, como lo escribe el CRM en el mensaje. */
  function venceTexto(instante) {
    var fecha = new Date(instante);
    try {
      var dia = new Intl.DateTimeFormat('es-CO', { timeZone: zonaNegocio(), day: 'numeric', month: 'long' }).format(fecha);
      var hora = new Intl.DateTimeFormat('es-CO', { timeZone: zonaNegocio(), hour: 'numeric', minute: '2-digit', hour12: true }).format(fecha);
      return dia + ' a las ' + hora.replace(/\s+/g, ' ');
    } catch (e) {
      return fechaHora(fecha.toISOString());
    }
  }

  /** El mensaje que le llegaría, con las mismas reglas del CRM (`textoDelEnvio`); el enlace se ve como «[enlace]». */
  function vistaPreviaDocumento(d, doc) {
    var base = String(d.mensaje || '').trim() || String(d.texto || '');
    var conEnlace = base.indexOf('{enlace}') >= 0 ? base : base + '\n{enlace}';
    var vence = venceTexto(ahora() + d.horas * 3600000);
    var sinDoblePunto = /\.$/.test(vence) ? conEnlace.split('{vence}.').join('{vence}') : conEnlace;
    return sinDoblePunto.split('{documento}').join(doc.titulo).split('{vence}').join(vence).split('{enlace}').join('[enlace al documento]');
  }

  function documentoElegido(d) {
    if (!d || !d.elegido) return null;
    for (var i = 0; i < d.lista.length; i++) if (d.lista[i].id === d.elegido) return d.lista[i];
    return null;
  }

  /** Abre «Enviar documento»: pide al CRM la lista de lo que quien mira puede enviar a esta conversación. */
  function abrirDocumentos() {
    var clave = estado.clave;
    var h = cabeceras();
    estado.avisoDoc = null;
    estado.docs = { fase: 'cargando', lista: [], texto: '', horas: 24, aperturas: 3, elegido: null, mensaje: '', confirmar: false, enviando: false, error: '' };
    estado.foco = 'docs:cerrar';
    repintar();
    if (!h) {
      estado.docs.fase = 'error';
      estado.docs.error = 'Vuelve a iniciar sesión en Chatwoot.';
      repintar();
      return;
    }
    fetch(API_DOCUMENTOS + '?conversacion=' + encodeURIComponent(estado.conversacion), { method: 'GET', headers: h, credentials: 'omit' })
      .then(leer)
      .then(
        function (r) {
          if (detenido || estado.clave !== clave || !estado.docs) return;
          var c = r.cuerpo || {};
          if (r.ok && Array.isArray(c.documentos)) {
            estado.docs.fase = 'lista';
            estado.docs.lista = c.documentos;
            estado.docs.texto = String(c.texto || '');
            estado.docs.horas = Number(c.horasVigencia) || 24;
            estado.docs.aperturas = Number(c.aperturas) || 3;
            estado.foco = c.documentos.length ? 'docs:' + c.documentos[0].id : 'docs:cerrar';
          } else {
            estado.docs.fase = 'error';
            estado.docs.error = String((c.errores && c.errores.general) || c.mensaje || 'No pudimos traer los documentos.');
          }
          repintar();
        },
        function () {
          if (detenido || estado.clave !== clave || !estado.docs) return;
          estado.docs.fase = 'error';
          estado.docs.error = 'Sin conexión con el CRM. Vuelve a intentarlo.';
          repintar();
        }
      );
  }

  function cerrarDocumentos() {
    estado.docs = null;
    estado.foco = 'docs:abrir';
    repintar();
  }

  /** Lo envía a esta conversación (después de confirmar) y deja el aviso con hasta cuándo sirve el enlace. */
  function enviarDocumentoElegido() {
    var d = estado.docs;
    var doc = documentoElegido(d);
    if (!doc || d.enviando) return;
    var clave = estado.clave;
    d.enviando = true;
    d.error = '';
    repintar();
    anunciar('Enviando…');
    var texto = String(d.mensaje || '').trim();
    enviarFicha(API_DOCUMENTOS + '/' + encodeURIComponent(doc.id) + '/enviar', 'POST', {
      conversacion: Number(estado.conversacion),
      texto: texto && texto !== d.texto.trim() ? texto : null,
    }).then(function (r) {
      if (detenido || estado.clave !== clave || estado.docs !== d) return;
      if (r.ok) {
        var envio = r.ficha || {};
        estado.docs = null;
        estado.avisoDoc = {
          texto: '«' + doc.titulo + '» enviado.' + (envio.venceEn ? ' El enlace sirve hasta el ' + venceTexto(envio.venceEn).replace(/\.$/, '') + '.' : ''),
          tono: 'ok',
        };
        estado.foco = 'docs:abrir';
        repintar();
        anunciar(estado.avisoDoc.texto);
        return;
      }
      var e = r.errores || {};
      d.enviando = false;
      d.confirmar = false;
      d.error = 'No se envió: ' + String(e.general || r.mensaje || 'vuelve a intentarlo').replace(/\.$/, '') + '.';
      estado.foco = 'docs:enviar';
      repintar();
      anunciar(d.error);
    });
  }

  /** El bloque «Documentos» de «Cliente»: el botón, la lista, el mensaje con su vista previa y la confirmación. */
  function bloqueDocumentos(f) {
    var aviso = estado.avisoDoc
      ? nodo('p', { class: 'f-aviso f-aviso-llenar', 'data-aviso-doc': '', 'data-tono': estado.avisoDoc.tono, role: 'status' }, [
        icono(estado.avisoDoc.tono === 'ok' ? 'ok' : 'alerta'), nodo('span', {}, [estado.avisoDoc.texto]),
      ])
      : null;
    if (f.enviarDocumentos !== true) return null;
    var d = estado.docs;
    var hijos = [nodo('div', { class: 'f-bloque-titulo' }, ['Documentos'])];
    if (!d) {
      hijos.push(boton('f-boton', [icono('documento'), 'Enviar documento'], abrirDocumentos, {
        'data-enviar-documento': '', 'data-foco': 'docs:abrir', title: 'Le llega al cliente como un enlace que vence',
      }));
      if (aviso) hijos.push(aviso);
      return nodo('div', { class: 'f-bloque', 'data-bloque': 'documentos' }, hijos);
    }
    var cancelar = boton('f-texto-boton f-pequeno', ['Cancelar'], cerrarDocumentos, { 'data-cerrar-docs': '', 'data-foco': 'docs:cerrar' });
    var doc = documentoElegido(d);
    if (d.fase === 'cargando') {
      hijos.push(nodo('p', { class: 'f-meta', role: 'status' }, ['Buscando los documentos…']));
      hijos.push(cancelar);
    } else if (d.fase === 'error') {
      hijos.push(nodo('p', { class: 'f-error', role: 'alert', 'data-error-docs': '' }, [d.error]));
      hijos.push(nodo('div', { class: 'f-seg-form' }, [
        boton('f-boton', ['Reintentar'], abrirDocumentos, { 'data-reintentar-docs': '' }),
        cancelar,
      ]));
    } else if (!d.lista.length) {
      hijos.push(nodo('p', { class: 'f-meta', 'data-sin-docs': '' }, [
        'No hay documentos para enviar. En el CRM, en Documentos, el documento tiene que tener su archivo y su categoría marcada «Se envía a clientes».',
      ]));
      hijos.push(cancelar);
    } else if (!doc) {
      hijos.push(nodo('p', { class: 'f-meta' }, ['Elige qué enviar a esta conversación:']));
      hijos.push(nodo('ul', { class: 'f-docs', 'data-lista-docs': '' }, d.lista.map(function (x) {
        return nodo('li', {}, [boton('f-doc', [
          nodo('span', { class: 'f-doc-titulo' }, [x.titulo]),
          x.categoria ? nodo('span', { class: 'f-meta' }, [x.categoria]) : null,
        ], function () {
          d.elegido = x.id;
          d.mensaje = d.texto;
          d.confirmar = false;
          d.error = '';
          estado.foco = 'docs:mensaje';
          repintar();
        }, { 'data-documento': x.id, 'data-foco': 'docs:' + x.id })]);
      })));
      hijos.push(cancelar);
    } else {
      hijos.push(nodo('div', { class: 'f-doc-elegido', 'data-doc-elegido': doc.id }, [
        nodo('span', { class: 'f-doc-titulo' }, [doc.titulo]),
        d.enviando ? null : boton('f-texto-boton f-pequeno', ['Cambiar'], function () {
          d.elegido = null;
          d.confirmar = false;
          estado.foco = 'docs:' + doc.id;
          repintar();
        }, { 'data-cambiar-doc': '' }),
      ]));
      var idMensaje = 'negocio-ficha-doc-mensaje';
      var area = nodo('textarea', {
        id: idMensaje, class: 'f-entrada f-area', rows: '4', maxlength: '600', 'data-mensaje-doc': '', 'data-foco': 'docs:mensaje',
        'aria-describedby': 'negocio-ficha-doc-ayuda', readonly: d.confirmar || d.enviando ? 'readonly' : null,
      });
      area.value = d.mensaje;
      var previa = nodo('p', { class: 'f-doc-previa', 'data-vista-previa-doc': '' }, [vistaPreviaDocumento(d, doc)]);
      area.addEventListener('input', function () {
        d.mensaje = area.value;
        previa.textContent = vistaPreviaDocumento(d, doc);
      });
      hijos.push(nodo('label', { class: 'f-subtitulo f-etiqueta-doc', for: idMensaje }, ['Mensaje']));
      hijos.push(area);
      hijos.push(nodo('p', { class: 'f-ayuda', id: 'negocio-ficha-doc-ayuda' }, ['{documento} es el título, {enlace} el enlace y {vence} hasta cuándo sirve. Sin {enlace}, el enlace va al final.']));
      hijos.push(nodo('div', { class: 'f-subtitulo' }, ['Le llega esto:']));
      hijos.push(previa);
      hijos.push(nodo('p', { class: 'f-meta' }, [
        'El enlace sirve ' + d.horas + (d.horas === 1 ? ' hora' : ' horas') + ' y se abre hasta ' + d.aperturas + (d.aperturas === 1 ? ' vez' : ' veces') + '.',
      ]));
      if (d.confirmar) {
        hijos.push(nodo('p', { class: 'f-aviso f-confirmar-doc', 'data-confirmar-doc': '', role: 'alert' }, [icono('info'), nodo('span', {}, [
          '¿Enviar «' + doc.titulo + '» a esta conversación? Le llega al cliente en el momento. Si te equivocas, anula el enlace en Documentos.',
        ])]));
        hijos.push(nodo('div', { class: 'f-seg-form' }, [
          boton('f-boton', [d.enviando ? 'Enviando…' : 'Sí, enviar'], enviarDocumentoElegido, {
            'data-si-enviar-doc': '', 'data-foco': 'docs:si', 'aria-disabled': d.enviando ? 'true' : null, 'aria-busy': d.enviando ? 'true' : null,
          }),
          d.enviando ? null : boton('f-texto-boton f-pequeno', ['Volver'], function () {
            d.confirmar = false;
            estado.foco = 'docs:enviar';
            repintar();
          }, { 'data-volver-doc': '' }),
        ]));
      } else {
        hijos.push(nodo('div', { class: 'f-seg-form' }, [
          boton('f-boton', ['Enviar'], function () {
            var texto = String(d.mensaje || '').trim();
            if (texto && (texto.length < 5 || texto.length > 600)) {
              d.error = 'El mensaje va entre 5 y 600 caracteres (vacío: el de siempre).';
              estado.foco = 'docs:mensaje';
              repintar();
              return;
            }
            d.error = '';
            d.confirmar = true;
            estado.foco = 'docs:si';
            repintar();
          }, { 'data-enviar-doc': '', 'data-foco': 'docs:enviar' }),
          cancelar,
        ]));
      }
      if (d.error) hijos.push(nodo('p', { class: 'f-error', role: 'alert', 'data-error-docs': '' }, [d.error]));
    }
    return nodo('div', { class: 'f-bloque', 'data-bloque': 'documentos' }, hijos);
  }

  function seccionCliente(f) {
    var completo = clienteCompleto();
    var temp = f.temperatura ? par(TEMPERATURA, f.temperatura) : null;
    var etapas = Array.isArray(f.pipeline) ? f.pipeline : [];
    // («deja la sección de etapa fija, que no se deba abrir»): siempre abierta, sin plegar.
    var s = seccion('cliente', 'Cliente');
    var panel = nodo('div', { class: 'f-panel', id: 'negocio-ficha-panel-cliente', 'data-panel-cliente': '' });
    var dl = nodo('dl', { class: 'f-filas' });
    filaEtapa(dl, f, etapas);
    if (completo) {
      filaTemperatura(dl, f, temp);
      var cons = f.consentimientoDatos ? par(CONSENTIMIENTO, f.consentimientoDatos.estado) : CONSENTIMIENTO.sin_registro;
      fila(dl, 'Datos personales', [estadoEnLinea(cons[0], cons[1]), f.consentimientoDatos && f.consentimientoDatos.fecha ? meta(fechaSola(f.consentimientoDatos.fecha)) : null]);
      var aut = par(AUTORIZACION, f.autorizacionComercial || 'sin_dato');
      fila(dl, 'Autorización comercial', [estadoEnLinea(aut[0], aut[1])]);
    }
    panel.appendChild(dl);
    var cliente = bloqueCliente(f);
    if (cliente) panel.appendChild(cliente);

    // el resumen del caso que deja la IA en la ficha al cerrar cada tramo va en el mismo bloque, arriba;
    // debajo, lo del último paso a una persona (la nota de traspaso), como antes.
    var caso = f.resumenCaso && f.resumenCaso.texto ? f.resumenCaso : null;
    var r = f.resumenTraspaso && (f.resumenTraspaso.texto || f.resumenTraspaso.linea) ? f.resumenTraspaso : null;
    if (caso || r) {
      var ver = estado.verResumen;
      var fechaBloque = caso ? caso.fecha : r.fecha;
      panel.appendChild(nodo('div', { class: 'f-bloque', 'data-bloque': 'resumen' }, [
        nodo('div', { class: 'f-bloque-titulo' }, [nodo('span', {}, [caso ? 'Resumen del caso' : 'Lo que ya dio, según la IA']), fechaBloque ? nodo('span', { class: 'f-meta' }, [fechaHora(fechaBloque)]) : null]),
        caso ? nodo('p', { class: 'f-resumen', 'data-resumen-caso': '' }, [caso.texto]) : null,
        r && !ver ? nodo('p', { class: 'f-una-linea', 'data-linea-ia': '' }, [(caso ? 'Al pasarla a una persona: ' : '') + lineaDeResumen(r)]) : null,
        r && ver ? nodo('div', { class: 'f-resumen', 'data-resumen': '', id: 'negocio-ficha-resumen' }, [r.texto || r.linea]) : null,
        r && r.texto ? boton('f-texto-boton f-pequeno', [ver ? 'Ver menos' : 'Ver la nota del paso a una persona'], function () {
          estado.verResumen = !estado.verResumen;
          estado.foco = 'ver-resumen';
          repintar();
        }, { 'aria-expanded': ver ? 'true' : 'false', 'data-ver-resumen': '', 'data-foco': 'ver-resumen' }) : null,
      ]));
    }
    var citas = (f.citas && f.citas.lista) || [];
    if (citas.length) {
      panel.appendChild(nodo('div', { class: 'f-bloque', 'data-bloque': 'citas' }, [
        nodo('div', { class: 'f-bloque-titulo' }, ['Citas']),
        nodo('ul', { class: 'f-lista' }, citas.map(function (c) { return nodo('li', {}, [textoCita(c)]); })),
      ]));
    }
    var notas = f.notas || {};
    var gestiones = notas.gestiones || [];
    if (notas.texto || gestiones.length) {
      panel.appendChild(nodo('div', { class: 'f-bloque', 'data-bloque': 'notas' }, [
        nodo('div', { class: 'f-bloque-titulo' }, ['Notas y gestiones']),
        notas.texto ? nodo('p', { class: 'f-resumen' }, [notas.texto]) : null,
        gestiones.length ? nodo('ul', { class: 'f-lista' }, gestiones.map(function (g) {
          return nodo('li', {}, [[fechaSola(g.fecha), de(GESTION, g.tipo), de(GESTION, g.resultado), g.nota || ''].filter(Boolean).join(' · ')]);
        })) : null,
      ]));
    }
    var seguimiento = bloqueSeguimiento(f);
    if (seguimiento) panel.appendChild(seguimiento);
    var documentos = bloqueDocumentos(f);
    if (documentos) panel.appendChild(documentos);
    if (completo && f.persona && f.persona.rutaCrm && CRM) {
      panel.appendChild(nodo('div', { class: 'f-bloque', 'data-bloque': 'crm' }, [
        nodo('a', { class: 'f-enlace', href: CRM + f.persona.rutaCrm, target: '_blank', rel: 'noopener noreferrer' }, [
          'Abrir la ficha en el CRM', icono('externo'), nodo('span', { class: 'f-sr' }, [' (se abre en otra pestaña)']),
        ]),
      ]));
    }
    s.appendChild(panel);
    return s;
  }

  function pintar(raiz) {
    recordarFicha();
    var cuerpoViejo = raiz.querySelector('[data-cuerpo]');
    if (estado.pintada === estado.version && cuerpoViejo) return;
    estado.pintada = estado.version;
    // El foco del teclado sobrevive al repintado: vuelve al mismo control (o al que pidió la acción).
    var activo = document.activeElement;
    var foco = estado.foco || (activo && raiz.contains(activo) && activo.getAttribute('data-foco')) || null;
    estado.foco = null;
    var zona = raiz.querySelector('[data-anuncio]');
    if (!zona) {
      zona = nodo('div', { class: 'f-sr', 'data-anuncio': '', 'aria-live': 'polite', 'aria-atomic': 'true' });
      raiz.appendChild(zona);
    }
    var cuerpo = nodo('div', { 'data-cuerpo': '' }, [cabecera()]);
    if (estado.fase === 'cargando') {
      cuerpo.appendChild(nodo('p', { class: 'f-estado-carga', role: 'status' }, ['Cargando la ficha…']));
      ['62%', '88%', '45%', '74%'].forEach(function (w) { cuerpo.appendChild(nodo('div', { class: 'f-hueso', style: 'width:' + w, 'aria-hidden': 'true' })); });
    } else if (estado.fase === 'error') {
      cuerpo.appendChild(nodo('div', { class: 'f-error-carga', 'data-error': '' }, [
        icono('alerta'),
        nodo('div', {}, [
          nodo('p', { role: 'status' }, ['No se pudo cargar la ficha del CRM: ' + estado.error + '. Abajo quedan los datos de Chatwoot.']),
          boton('f-boton', ['Reintentar'], function () { cargar(true); }, { 'data-reintentar': '', 'data-foco': 'reintentar' }),
        ]),
      ]));
    } else if (estado.fase === 'lista' && estado.datos) {
      var f = estado.datos;
      // Orden pedido por el equipo: «Cliente» de primeras, «Para agendar» abajo, el centro igual.
      // F5: las otras conversaciones de la persona, justo después de las alertas (antes quedaban al final del panel).
      [alertas(f), seccionDuplicados(f), seccionHistorial(), seccionCliente(f), seccionPersona(f), seccionAgendar(f)].forEach(function (x) { if (x) cuerpo.appendChild(x); });
    }
    if (cuerpoViejo) raiz.replaceChild(cuerpo, cuerpoViejo);
    else raiz.insertBefore(cuerpo, zona);
    if (foco) {
      var destino = cuerpo.querySelector('[data-foco="' + foco + '"]');
      if (!destino && /^valor:/.test(foco)) destino = cuerpo.querySelector('[data-foco="editar:' + foco.slice(6) + '"]');
      if (destino) {
        try { destino.focus({ preventScroll: true }); } catch (e) { destino.focus(); }
      }
    }
  }

  // ───────────────────────────── cargar y vigilar ─────────────────────────────

  function cargar(forzar) {
    var c = conversacionActual();
    if (!c || !sesion()) return;
    if (!forzar && estado.clave === c.clave && estado.fase !== 'nada') return;
    var pedido = ++estado.pedido;
    var otra = estado.clave !== c.clave;
    estado.clave = c.clave;
    estado.conversacion = c.id;
    estado.edicion = null;
    // Otra conversación: nada de lo que se estaba cambiando en la anterior (su respuesta tardía no se pinta: `clave`).
    if (otra) { estado.verResumen = false; estado.cambiando = null; estado.errorCliente = null; estado.llenando = false; estado.avisoLlenar = null; estado.confirmarPaso = false; estado.pasando = false; estado.avisoPaso = null; estado.desplegable = null; estado.llamada = null; estado.tareaNueva = null; estado.guardandoSeg = false; estado.avisoSeg = null; estado.docs = null; estado.avisoDoc = null; }
    // Otra conversación: lo de la anterior se va YA (nunca datos de otro cliente a la vista).
    if (otra || estado.fase !== 'lista') {
      estado.fase = 'cargando';
      estado.datos = null;
      estado.lenta = false;
      if (relojLenta) clearTimeout(relojLenta);
      relojLenta = setTimeout(function () {
        if (pedido === estado.pedido && estado.fase === 'cargando') { estado.lenta = true; asegurar(); }
      }, ESPERA_OCULTAS_MS);
    }
    // #36: vista hace un momento (y sin cambios pendientes): se pinta la que ya se tenía, sin pedirla otra vez.
    var fresca = !forzar && otra ? fichaFresca(c.clave) : null;
    if (fresca && fresca.datos && fresca.datos.activo === true) {
      if (relojLenta) clearTimeout(relojLenta);
      estado.fase = 'lista';
      estado.datos = fresca.datos;
      estado.leidaEn = fresca.en;
      estado.confiable = true;
      cargarHistorial(c, fresca.datos);
      buscarDuplicados(c, fresca.datos);
      estado.version++;
      asegurar();
      return;
    }
    estado.version++;
    asegurar();
    pedirFicha(c.id).then(
      function (j) {
        if (pedido !== estado.pedido || estado.clave !== c.clave) return;
        estado.leidaEn = Date.now();
        if (!j || j.activo !== true) {
          estado.fase = 'apagada';
          estado.datos = null;
        } else {
          estado.fase = 'lista';
          estado.datos = j;
          estado.confiable = true;
          cargarHistorial(c, j);
          buscarDuplicados(c, j);
        }
        estado.version++;
        asegurar();
      },
      function (err) {
        if (pedido !== estado.pedido || estado.clave !== c.clave) return;
        estado.fase = 'error';
        estado.error = err.message;
        estado.datos = null;
        estado.confiable = false;
        estado.version++;
        log('no se pudo leer la ficha de la conversación ' + c.id + ': ' + err.message);
        asegurar();
      }
    );
  }

  var avisoSinPanel = false;
  function asegurar() {
    if (detenido) return;
    var c = conversacionActual();
    var raiz = document.getElementById(ID_FICHA);
    if (!c || !sesion()) {
      if (raiz) raiz.remove();
      desmarcarTodo();
      if (!c) { estado.clave = null; estado.fase = 'nada'; estado.datos = null; estado.edicion = null; }
      return;
    }
    if (estado.clave !== c.clave) {
      cargar(false);
      return; // cargar vuelve a llamar a asegurar
    }
    if (estado.fase === 'apagada' || estado.fase === 'nada') {
      if (raiz) raiz.remove();
      desmarcarTodo();
      return;
    }
    var lista = panelContacto();
    if (!lista) {
      if (raiz) raiz.remove();
      if (!avisoSinPanel) log('no encuentro las secciones del panel «Contacto» (.list-group con button.drag-handle h5): no pongo la ficha ni oculto nada');
      avisoSinPanel = true;
      return;
    }
    avisoSinPanel = false;
    asegurarEstilo();
    if (!raiz) {
      raiz = nodo('section', { id: ID_FICHA, 'aria-label': 'Ficha del cliente' });
      estado.pintada = -1;
    }
    if (raiz.parentElement !== lista.parentElement || raiz.nextSibling !== lista) lista.parentElement.insertBefore(raiz, lista);
    try {
      pintar(raiz);
    } catch (err) {
      // F2-10: unos datos que la ficha no sabe dibujar nunca dejan «Cargando» sin el panel nativo: error y secciones a la vista.
      log('no se pudo dibujar la ficha: ' + (err && err.message));
      estado.fase = 'error';
      estado.error = 'la ficha no se pudo dibujar';
      estado.datos = null;
      estado.edicion = null;
      estado.confiable = false;
      estado.version++;
      try { pintar(raiz); } catch (e2) { raiz.remove(); }
    }
    // Solo con la ficha cargada se ocultan las secciones nativas (o mientras carga otra conversación, si el CRM ya
    // respondió antes y no tarda más de ESPERA_OCULTAS_MS). Con error o apagada, a la vista.
    var ocultar = estado.fase === 'lista' || (estado.fase === 'cargando' && estado.confiable && !estado.lenta);
    marcar(lista, ocultar);
    marcarContacto(lista, ocultar);
  }

  var pendiente = false;
  // Sin `attributes`: lo que este script escribe en atributos no lo vuelve a despertar (sin bucles).
  var observador = new MutationObserver(function () {
    if (pendiente || detenido) return;
    pendiente = true;
    raf(function () { pendiente = false; asegurar(); });
  });
  observador.observe(document.body, { childList: true, subtree: true, characterData: true });

  var alVolver = function () {
    if (detenido || (document.visibilityState && document.visibilityState !== 'visible')) return;
    // Con un dato a medio completar no se relee (se perdería lo escrito); tampoco mientras la IA llena.
    if (estado.edicion || estado.llenando) return;
    if (estado.clave && Date.now() - estado.leidaEn > RELEER_AL_VOLVER_MS) cargar(true);
  };
  window.addEventListener('focus', alVolver);

  window.__negocioFichaContacto = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página. */
    detener: function () {
      detenido = true;
      observador.disconnect();
      window.removeEventListener('focus', alVolver);
      [relojLenta, relojAnuncio, relojAnuncioBorrar].forEach(function (r) { if (r) clearTimeout(r); });
      var r = document.getElementById(ID_FICHA);
      if (r) r.remove();
      desmarcarTodo();
    },
    textoParaCopiar: textoParaCopiar,
  };

  asegurar();
})();
