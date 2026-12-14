/*
 * ajustes del panel de Chatwoot del negocio. Lo carga `cargador.js`, el
 * único script en `DASHBOARD_SCRIPTS` (ops/compose/prod/chatwoot/registrar-botones-ia.sh). Sin fork
 * de Chatwoot.
 *
 * 1. «IA en este chat»: un botón en la caja de respuesta, junto al de plantillas de WhatsApp. Hace
 *    lo mismo que las macros «IA: apagar en este chat» / «IA: encender en este chat» (v-06): pone o
 *    quita la etiqueta `ia-apagada` y deja una nota privada que dice quién lo hizo. Va con la sesión
 *    de Chatwoot de quien pulsa (la API del mismo origen, con las cabeceras de su sesión): la nota y
 *    la etiqueta quedan a su nombre. Lo puede usar cualquier persona de la cuenta. Enseña el estado
 *    real (como «Que siga la IA» de una instalación real): encendida, apagada, en pausa (la lleva una persona) o
 *    apagada en la línea (sin bot). Al encender una conversación abierta, la devuelve a la IA
 *    (`pending`).
 * 2. «IA de WhatsApp» (al final del menú de la izquierda): el apagado general, portado de abogados
 *    (`panel-incrustado/public/chatwoot/encender-agente.js`). Encendida = el Agent Bot conectado a la
 *    bandeja. El estado lo da el CRM (`/api/chatwoot-botones/interruptores`), que lo pregunta a
 *    Chatwoot; solo un administrador de Chatwoot lo cambia (lo comprueba el CRM contra Chatwoot).
 * Req. 05 del negocio: al abrirlo, cada línea enseña su identificación (bandeja, número y
 *    canal), su estado de conexión con la regla en el `title`, su agente de IA (o «Ninguno: la atienden
 *    asesoras») y su interruptor (`/api/chatwoot-botones/lineas`, `backend/.../chatwoot-botones/lineas.ts`).
 *    Cada línea va por separado: cambiar una no toca las demás. Si el CRM no tiene esa ruta, se ve lo de antes.
 * 3. Oculta del menú «Mi bandeja de entrada», «Menciones», «Participar», «Desatendido» y el grupo
 *    «Contactos» a todos; y a quien NO es administrador de la cuenta (las asesoras), además «Carpetas»,
 * «Equipos», «Canales» y «Ajustes». Solo a la vista: las rutas siguen y se puede entrar
 *    por URL. «Etiquetas» se queda.
 * 4. Pinta de verde suave, en la lista, las conversaciones sin respuesta (el último mensaje que no
 *    es actividad ni nota privada es del cliente), y de azul la conversación ABIERTA (`.active`),
 *    que gana al verde. La selección múltiple (`.selected`) conserva el color de Chatwoot.
 * 5. «La IA continúa» (el «Que siga la IA» de una instalación real): junto a «IA encendida», solo si el
 *    CRM lo tiene encendido (`CRM_IA_CONTINUA`, `/api/chatwoot-botones/ia-continua`). Al pulsarlo (con
 *    confirmación) el CRM comprueba la sesión y que quien pulsa puede ver la conversación, y el agente
 *    la retoma: quita `ia-apagada`, la pasa a `pending` (la asignación no se toca), responde YA lo que
 *    el cliente espera con sus reglas de siempre (si lo último no es de ella, solo la reactiva) y deja
 *    una nota privada con quién y cuándo. Un doble clic no da dos respuestas (botón desactivado mientras
 *    trabaja, candado en el agente y la llave del turno, que es la del mensaje).
 * 6. Pestañas («mejor: mías, espera a una asesora, la lleva la IA, Todos»): la
 *    fila de pestañas de la lista queda Mías · Pendiente asignación inicial (antes «Espera a una asesora»; req. 14 de la
 * negocio) · La lleva la IA · Todos. Mías es la nativa; «Sin
 *    asignar» y la «Todos» nativa se ocultan. Las tres propias llevan el número del servidor (las dos primeras, su
 *    color); al tocarlas se ve la LISTA NATIVA de Chatwoot con su filtro (assignee all + estado; «Espera» además en
 *    la ruta unattended). «Todos» es TODO: cualquier estado, todas las líneas (responsable: «no debería ocultar
 *    números ni cifras»).
 * 7. «✓ Resolver» (Andrés, Marketing): en cada tarjeta abierta, marca la conversación como resuelta sin
 *    abrirla, con «Deshacer». Y un «gracias» suelto (solo cortesía, solo emoji o un sticker) ya no pone la tarjeta en
 *    verde (esCortesia).
 * 8. Asignar a quien abre (Andrés): una asesora (rol agent) que abre una conversación abierta sin asesora
 *    se la queda asignada. «Tomar el control» asigna a quien lo pulsa (asesora o administrador). Las dos cosas pasan por
 *    el CRM (`/api/chatwoot-botones/tomar`), que las pone en fila: si dos toman la misma a la vez, gana la primera y la
 *    segunda ve quién la tiene. Nunca se le quita la conversación a nadie (eso es «Asignado a», a mano).
 * 9. Filtros dentro de la vista activa (req. 14 del negocio): etiqueta (la ruta nativa label/:label) y
 * actividad (la lista paginada por última actividad, recortada en el navegador) se acumulan con la pestaña activa, exactos en el servidor y
 *    con los números de las pestañas iguales a la lista. El diseño, lo descartado y lo que no se puede está en la sección 9.
 * 10. La bandeja de las asesoras (reuniones del 18 y): atajos con número bajo los filtros
 *    («Agendó con la IA», «Calientes», «Pide una persona»…; el catálogo lo da el CRM), «La lleva la IA» y «Todos» sin su
 *    total a la vista, un selector de orden (llegada, sin respuesta), las actividades de temperatura ocultas y la ficha
 * abierta al abrir cada conversación, con su botón a la vista.: el negocio elige en el CRM qué
 *    listas se ven y cómo se llaman, «Sin responder» (más de N min), listas de varias condiciones («Pendientes de
 *    gestión», «Calientes sin agendar») que se abren como carpeta de cada persona (las crea este script con su sesión,
 *    con `CRM_BANDEJA_CARPETAS`), el orden al entrar y si la ficha se abre sola. Detalle en la sección 10.
 * («se demora muuucho», «no me deja clickear», «no me deja seleccionar varias»): los números van en
 *    segundo plano, con caché corta y detrás de la lista de Chatwoot (sección 6); todos los atajos se pueden tocar y
 *    marcar varios a la vez, igual que varias etiquetas en «Etiqueta…» (cualquiera de las marcadas, por `labels[]` en la
 *    petición de la lista), con «Mostrando: …» y «Quitar filtros»; lo marcado se recuerda en el navegador (sección 9).
 * (la IA solo en la 304). Qué líneas tienen IA lo dice el CRM
 *    (`bandejasIa` de /interruptores, de `CRM_BANDEJAS_IA`), nunca una lista en este archivo. En una línea sin IA (la 300,
 *    las de QR): no hay pestaña «La lleva la IA», la fila de filtros dice «Línea atendida solo por asesoras», «IA en este
 *    chat» dice «Sin IA en esta línea» y «La IA continúa» no se ofrece. Con una línea elegida (…/inbox/:id), «Pendiente
 *    asignación inicial» es la de esa línea (sección 6). Sin saber qué dice el CRM, todo como antes.
 *
 * Aquí no hay ningún secreto: la sesión es la de Chatwoot (cookie `cw_d_session_info`, la que escribe
 * el propio Chatwoot). Si no encuentra dónde ponerse, no pone nada y lo dice en `console.debug`.
 * Selectores sacados del código de Chatwoot v4.17.1 (ReplyBottomPanel.vue, Sidebar.vue,
 * SidebarGroupLeaf.vue, SidebarCollapsedPopover.vue, ConversationCard.vue, ChatList.vue, ChatTypeTabs.vue,
 * ui/Tabs/Tabs.vue, ui/Tabs/TabsItem.vue): las pruebas de
 * frontend-crm/src/app/chatwoot-botones/botones-ia.spec.ts imitan ese DOM.
 */
(function () {
  'use strict';
  if (window.__negocioBotonesIa) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioBotonesIaSrc || '';
  var API_CRM = '';
  var API_CONTINUA = '';
  var API_LINEAS = '';
  /** el aviso «IA en este chat» a la auditoría del CRM (`/api/chatwoot-botones/traza/ia-chat`). */
  var API_TRAZA_IA_CHAT = '';
  /** los números de todos los atajos en una llamada al CRM (`/api/chatwoot-botones/conteos-atajos`). */
  var API_CONTEOS = '';
  /** Tomar una conversación sin quitársela a nadie (`/api/chatwoot-botones/tomar`, sección 8). */
  var API_TOMAR = '';
  try {
    API_CRM = SRC ? new URL('/api/chatwoot-botones/interruptores', SRC).toString() : '';
    API_CONTINUA = SRC ? new URL('/api/chatwoot-botones/ia-continua', SRC).toString() : '';
    API_LINEAS = SRC ? new URL('/api/chatwoot-botones/lineas', SRC).toString() : '';
    API_TRAZA_IA_CHAT = SRC ? new URL('/api/chatwoot-botones/traza/ia-chat', SRC).toString() : '';
    API_CONTEOS = SRC ? new URL('/api/chatwoot-botones/conteos-atajos', SRC).toString() : '';
    API_TOMAR = SRC ? new URL('/api/chatwoot-botones/tomar', SRC).toString() : '';
  } catch (e) {
    API_CRM = '';
    API_CONTINUA = '';
    API_LINEAS = '';
    API_TRAZA_IA_CHAT = '';
  }

  var ETIQUETA = 'ia-apagada';
  /** el aviso de una línea sin IA (fila de filtros, «IA en este chat» y «La IA continúa»). */
  var LINEA_SOLO_ASESORAS = 'Línea atendida solo por asesoras';
  var ID_CHAT = 'negocio-ia-chat';
  var ID_MENU = 'negocio-ia-general';
  var ID_CONTINUA = 'negocio-ia-continua';
  var ID_AVISO_CONTINUA = 'negocio-ia-continua-aviso';
  var ID_ESTILO = 'negocio-botones-ia-estilo';
  var MARCA_SIN_RESPUESTA = 'data-negocio-sin-respuesta';
  /** ámbar, «la IA la pasó a una persona y ninguna asesora ha respondido» (ver esperaPersona). */
  var MARCA_ESPERA_PERSONA = 'data-negocio-espera-persona';
  /** morado suave, «la lleva la IA y ya le respondió» (ver laLlevaLaIa). */
  var MARCA_LLEVA_IA = 'data-negocio-lleva-ia';
  /** la leyenda de los colores entre «Conversaciones» y las pestañas. */
  var ID_LEYENDA = 'negocio-leyenda-colores';
  /** En <html> cuando el perfil dice `administrator` en la cuenta de la URL: ve lo que se oculta a las asesoras. */
  var ATR_ADMIN = 'data-negocio-admin';
  /** Las entradas del menú que se ocultan, por su `name` de Sidebar.vue (no por el texto traducido). */
  var OCULTAS = ['Mentions', 'Participating', 'Unattended'];
  /** Las mismas, por su ruta (el menú plegado no lleva `name`: SidebarCollapsedPopover.vue). */
  var RUTAS_OCULTAS = ['/mentions/conversations', '/participating/conversations', '/unattended/conversations'];
  var CADA_MS_GENERAL = 5 * 60 * 1000;
  /** Req. 05: con el panel abierto, el estado de las líneas se vuelve a medir cada minuto (el CRM lo guarda 30 s). */
  var CADA_MS_LINEAS = 60 * 1000;
  var CADA_MS_CHAT = 60 * 1000;

  /** 6. Pestañas. Los atributos que se ponen en el DOM de Chatwoot (Vue no los toca: no son suyos). */
  /** En la caja de las pestañas (Tabs.vue) cuando ya lleva las nuestras. */
  var ATR_PESTANAS = 'data-negocio-pestanas';
  /** En cada <li> nativo: me | unassigned | all (el orden de ASSIGNEE_TYPE_TAB_PERMISSIONS en v4.17.1). */
  var ATR_NATIVA = 'data-negocio-nativa';
  /** En `.conversations-list-wrap` mientras manda una pestaña propia (espera | ia | todos): Mías no puede parecer activa. */
  var ATR_PESTANA = 'data-negocio-pestana';
  var NATIVAS = ['me', 'unassigned', 'all'];
  var CADA_MS_PESTANAS = 30 * 1000;
  /**
   * Cada pestaña propia es la LISTA NATIVA de Chatwoot con un filtro (responsable, tarde: «debería mostrar
   * normal, no ser otra bandeja con menos datos»): la «Todos» nativa (assignee all, oculta) + un estado del desplegable
   * (`estado`) y, para «Pendiente asignación inicial», la ruta nativa `unattended` (conversation_unattended en
   * conversation.routes.js, `conversationType: 'unattended'`). El número sale de GET …/conversations/meta (`consulta`,
   * ConversationFinder de v4.17.1), el mismo filtro que la lista:
   *  espera  `status=open` + `conversation_type=unattended`: el scope Conversation.unattended es
   *          `first_reply_created_at IS NULL OR waiting_since IS NOT NULL`.
   *  ia      `status=pending`: la IA atiende en pending.
   *  todos   `status=all`: en ConversationFinder#filter_by_status, `return if params[:status] == 'all'` (open, pending,
   *          resolved y snoozed). Responsable: «no debería ocultar números ni cifras». Sin color: neutra como Mías.
   */
  var PESTANAS = {
    espera: {
      id: 'negocio-pestana-espera',
      nombre: 'Pendiente asignación inicial',
      color: 'rgb(245, 158, 11)',
      estado: 'open',
      ruta: 'unattended',
      consulta: 'status=open&conversation_type=unattended&assignee_type=all',
      titulo: 'Conversaciones abiertas sin primera respuesta del equipo o en las que el cliente espera respuesta. De todas las asesoras.',
    },
    ia: {
      id: 'negocio-pestana-ia',
      nombre: 'La lleva la IA',
      color: 'rgb(114, 138, 173)',
      estado: 'pending',
      ruta: null,
      consulta: 'status=pending&assignee_type=all',
      titulo: 'Conversaciones que está atendiendo la IA, en todas las líneas.',
      chapa: false, // : el total no le sirve a nadie (crece sin parar); va en el title y cuentan los atajos
    },
    todos: {
      id: 'negocio-pestana-todos',
      nombre: 'Todos',
      color: null,
      estado: 'all',
      ruta: null,
      consulta: 'status=all&assignee_type=all',
      titulo: 'Todas las conversaciones de todas las líneas y asesoras: abiertas, pendientes, pospuestas y resueltas.',
      chapa: false,
    },
  };
  /** Las nativas que se ocultan: «Todos» se usa por debajo (clic programático); si una queda activa sin pestaña propia, a Mías. */
  var NATIVAS_OCULTAS = ['unassigned', 'all'];
  /** Intentos por filtro y activación (clic en «Todos», estado): sin bucles si Chatwoot no responde. */
  var INTENTOS_MAX = 3;
  /** Las clases de estado de TabsItem.vue (v4.17.1): las nuestras copian la forma de la nativa sin su estado. */
  var CLASES_A_ESTADO = ['text-n-blue-11', 'after:bg-n-brand', 'after:opacity-100', 'text-n-slate-11', 'after:bg-transparent', 'after:opacity-0'];
  var CLASES_A_INACTIVA = ['text-n-slate-11', 'after:bg-transparent', 'after:opacity-0'];
  var CLASES_CHAPA_ESTADO = ['bg-n-blue-3', 'text-n-blue-11', 'bg-n-alpha-1', 'text-n-slate-10'];
  var CLASES_CHAPA_INACTIVA = ['bg-n-alpha-1', 'text-n-slate-10'];

  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (texto) { try { console.debug('[botones-ia] ' + texto); } catch (e) { /* nada */ } };

  // ───────────────────────────── sesión de Chatwoot ─────────────────────────────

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

  function leerRespuesta(r) {
    return r.text().then(function (t) {
      var j = {};
      try { j = t ? JSON.parse(t) : {}; } catch (e) { j = {}; }
      if (!r.ok) throw new Error(j.error || j.mensaje || j.message || 'error ' + r.status);
      return j;
    });
  }

  /**
   * La API de Chatwoot del mismo origen, con las cabeceras de la sesión de quien está conectado. QA (#36):
   * un GET que ya está en vuelo no sale otra vez (p. ej. la conversación abierta, pedida dos veces al abrirla): se comparte
   * su respuesta.
   */
  var getEnVuelo = {};
  function chatwoot(metodo, ruta, cuerpo) {
    if (metodo === 'GET' && cuerpo === undefined) {
      if (getEnVuelo[ruta]) return getEnVuelo[ruta];
      var p = chatwootSinRepetir(metodo, ruta, cuerpo);
      getEnVuelo[ruta] = p;
      var soltar = function () { if (getEnVuelo[ruta] === p) delete getEnVuelo[ruta]; };
      p.then(soltar, soltar);
      return p;
    }
    return chatwootSinRepetir(metodo, ruta, cuerpo);
  }
  function chatwootSinRepetir(metodo, ruta, cuerpo) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = {
      'Content-Type': 'application/json',
      'access-token': s['access-token'],
      client: s.client,
      uid: s.uid,
      'token-type': s['token-type'] || 'Bearer',
    };
    if (s.expiry) h.expiry = String(s.expiry);
    return fetch(ruta, {
      method: metodo,
      headers: h,
      credentials: 'same-origin',
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }).then(leerRespuesta);
  }


  /**
   * la marca aleatoria de este navegador en Chatwoot (la crea `cargador.js`; si no está, aquí), en
   * `X-Dispositivo` de cada llamada al CRM, para el historial de accesos. No es secreta ni una huella del equipo.
   */
  function dispositivo() {
    try {
      var d = window.localStorage.getItem('negocio.dispositivo');
      if (d && /^[A-Za-z0-9-]{8,64}$/.test(d)) return d;
      d = window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 14);
      window.localStorage.setItem('negocio.dispositivo', d);
      return d;
    } catch (e) {
      return '';
    }
  }

  /** El CRM (otro origen): la sesión va en X-Cw-*, sin cookies; el CRM la comprueba contra Chatwoot. */
  function crm(metodo, url, cuerpo) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = {
      'Content-Type': 'application/json',
      'X-Cw-Access-Token': s['access-token'],
      'X-Cw-Client': s.client,
      'X-Cw-Uid': s.uid,
    };
    var d = dispositivo();
    if (d) h['X-Dispositivo'] = d;
    return fetch(url, {
      method: metodo,
      headers: h,
      credentials: 'omit',
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }).then(leerRespuesta);
  }

  // ───────────────────────────── estilos (una vez) ─────────────────────────────

  function css() {
    var reglas = [];
    OCULTAS.forEach(function (n) {
      reglas.push('aside li[name="' + n + '"]');
    });
    RUTAS_OCULTAS.forEach(function (r) {
      reglas.push('li:has(> a[href$="' + r + '"])');
    });
    // «Contactos», el grupo entero: su <li> de arriba, el que tiene como
    // hijo directo el encabezado `[name="Contacts"]` (en producción es un DIV; sin etiqueta en el
    // selector). Se oculta con CSS y SIGUE en el DOM. El módulo «IA de WhatsApp» no lleva `name`, así
    // que no se oculta; las hojas «All Contacts», «Active»… caen con su grupo.
    reglas.push('aside li:has(> [name="Contacts"])');
    // Menú plegado: el icono del grupo (SidebarGroup plegado: li > div > a|button, sin `name`), por la
    // ruta de su primer hijo («Todos los contactos», /contacts?page=1) o por su icono `i-lucide-contact`
    // (Sidebar.vue), y los enlaces de su ventana flotante (SidebarCollapsedPopover, `.fixed`), por la ruta.
    reglas.push(
      'aside li:has(> div > a[href*="/contacts?"])',
      'aside li:has(> div > a[href$="/contacts"])',
      'aside li:has(> div > :is(a, button) > .i-lucide-contact)'
    );
    // «Mi bandeja de entrada»: grupo sin hijos, su encabezado es
    // `a[name="Inbox"]` hijo directo del <li> de arriba (medido en producción). Plegado: li > div > a
    // con href …/inbox-view o el icono `i-lucide-inbox` (Sidebar.vue; la hoja «Todas» usa el mismo
    // icono, pero va en li > a, no en li > div > a, así que no cae).
    reglas.push(
      'aside li:has(> [name="Inbox"])',
      'aside li:has(> div > a[href$="/inbox-view"])',
      'aside li:has(> div > :is(a, button) > .i-lucide-inbox)'
    );
    ['/contacts?', '/contacts/active', '/contacts/segments/', '/contacts/labels/'].forEach(function (r) {
      reglas.push('.fixed li:has(> a[href*="' + r + '"])');
    });
    // SOLO A LAS ASESORAS (para la salida a producción: menos ruido):
    // «Carpetas», «Equipos», «Canales» y «Ajustes». Van ocultos salvo que <html> lleve ATR_ADMIN (ver
    // asegurarRol): mientras no se sabe el rol, o si falla, siguen ocultos (a la asesora no le parpadean;
    // un administrador puede entrar por URL).
    // Carpetas, Equipos y Canales son subgrupos de Conversaciones y su cabecera NO lleva `name` (medido
    // en v4.17.1: li > div > button > div > span.i-lucide-…). Se reconocen por el icono de Sidebar.vue
    // (Folders = i-lucide-folder, Teams = i-lucide-users, Channels = i-lucide-mailbox), que está aunque
    // la sección vaya plegada y sin hijos, y por la ruta de sus hojas (custom_view, team, inbox;
    // «/inbox/» no casa con «/inbox-view» ni con «/settings/inboxes»). «Etiquetas» (i-lucide-tag) se
    // queda. Ajustes: grupo de arriba con hijos, encabezado `div[name="Settings"]` (la hoja «Settings»
    // de Captain es un li[name], no cae); plegado, su icono i-lucide-bolt (Sidebar.vue) o su ruta.
    var asesoras = [];
    ['i-lucide-folder', 'i-lucide-users', 'i-lucide-mailbox'].forEach(function (i) {
      asesoras.push('aside li:has(> div > button > div > .' + i + ')');
    });
    ['/custom_view/', '/team/', '/inbox/'].forEach(function (r) {
      asesoras.push('aside li:has(> ul > div > li > a[href*="' + r + '"])', '.fixed li:has(> a[href*="' + r + '"])');
    });
    asesoras.push(
      'aside li:has(> div[name="Settings"])',
      'aside li:has(> div > a[href$="/settings"])',
      'aside li:has(> div > :is(a, button) > .i-lucide-bolt)',
      '.fixed li:has(> a[href*="/settings/"])'
    );
    asesoras.forEach(function (r) {
      reglas.push('html:not([' + ATR_ADMIN + '="1"]) ' + r);
    });
    return (
      reglas.join(',\n') + ' { display: none !important; }\n' +
      // Sin respuesta: verde suave, legible en claro y en oscuro. La abierta (.active) y la
      // seleccionada (.selected) conservan el color de Chatwoot.
      '.conversation[' + MARCA_SIN_RESPUESTA + '="1"]:not(.active):not(.selected) { background-color: rgba(117, 167, 240, 0.14) !important; }\n' +
      '.conversation[' + MARCA_SIN_RESPUESTA + '="1"]:not(.active):not(.selected):hover { background-color: rgba(117, 167, 240, 0.22) !important; }\n' +
      // Espera a una persona: ámbar suave. Nunca a la vez que el verde (pintarLista pone solo una).
      '.conversation[' + MARCA_ESPERA_PERSONA + '="1"]:not(.active):not(.selected) { background-color: rgba(245, 158, 11, 0.16) !important; }\n' +
      '.conversation[' + MARCA_ESPERA_PERSONA + '="1"]:not(.active):not(.selected):hover { background-color: rgba(245, 158, 11, 0.24) !important; }\n' +
      // Leyenda de los colores: una línea pequeña entre el título y las pestañas.
      // La lleva la IA y ya le respondió: morado suave. Una sola marca por tarjeta (pintarLista).
      '.conversation[' + MARCA_LLEVA_IA + '="1"]:not(.active):not(.selected) { background-color: rgba(114, 138, 173, 0.12) !important; }\n' +
      '.conversation[' + MARCA_LLEVA_IA + '="1"]:not(.active):not(.selected):hover { background-color: rgba(114, 138, 173, 0.2) !important; }\n' +
      // La conversación ABIERTA (la de la URL) en azul bien visible: en
      // v4.17.1 la marca la clase `.active` (ConversationCard.vue y ConversationCardExpanded.vue, con
      // isActiveChat); `.selected` es la selección múltiple y se queda como la deja Chatwoot. Gana al
      // verde de «sin respuesta» (esa regla ya excluye .active). El borde izquierdo es una sombra
      // interior de 3 px: no mueve el contenido de la tarjeta.
      '.conversation.active { background-color: rgba(59, 130, 246, 0.16) !important; box-shadow: inset 3px 0 0 rgb(59, 130, 246) !important; }\n' +
      '#' + ID_CHAT + ' { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border-radius: 8px;' +
      ' border: 1px solid rgba(127, 127, 127, 0.35); background: transparent; color: inherit; font-size: 12px; font-weight: 600;' +
      ' line-height: 1; cursor: pointer; white-space: nowrap; flex-shrink: 0; }\n' +
      '#' + ID_CHAT + ':hover:not(:disabled) { background: rgba(127, 127, 127, 0.15); }\n' +
      '#' + ID_CHAT + ':disabled { opacity: 0.6; cursor: default; }\n' +
      '#' + ID_CHAT + ' [data-punto] { width: 8px; height: 8px; border-radius: 9999px; display: inline-block; flex-shrink: 0; }\n' +
      // «La IA continúa»: la misma forma que «IA encendida».
      '#' + ID_CONTINUA + ' { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border-radius: 8px;' +
      ' border: 1px solid rgba(89, 137, 208, 0.55); background: transparent; color: inherit; font-size: 12px; font-weight: 600;' +
      ' line-height: 1; cursor: pointer; white-space: nowrap; flex-shrink: 0; }\n' +
      '#' + ID_CONTINUA + ':hover:not(:disabled) { background: rgba(89, 137, 208, 0.12); }\n' +
      '#' + ID_CONTINUA + ':disabled { opacity: 0.6; cursor: default; }\n' +
      '#' + ID_AVISO_CONTINUA + ' { position: fixed; z-index: 2147483000; right: 16px; bottom: 16px; max-width: min(420px, calc(100vw - 32px));' +
      ' padding: 10px 14px; border-radius: 10px; font-size: 13px; line-height: 1.4; background: #111827; color: #f9fafb;' +
      ' box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25); }\n' +
      // 7. «✓ Resolver»: abajo a la derecha de la tarjeta; se ve al pasar el ratón, al enfocarlo con el
      // teclado y siempre en pantallas táctiles (hover: none).
      '.conversation [' + ATR_RESOLVER + '] { position: absolute; right: 10px; bottom: 8px; z-index: 2; width: 24px; height: 24px;' +
      ' display: inline-flex; align-items: center; justify-content: center; padding: 0; border-radius: 9999px;' +
      ' border: 1px solid rgba(89, 137, 208, 0.7); background: rgb(var(--surface-1, 255 255 255)); color: rgb(89, 137, 208);' +
      ' font-size: 13px; font-weight: 700; line-height: 1; cursor: pointer; opacity: 0; pointer-events: none; transition: opacity 0.12s; }\n' +
      '.conversation:hover [' + ATR_RESOLVER + '], .conversation [' + ATR_RESOLVER + ']:focus-visible { opacity: 1; pointer-events: auto; }\n' +
      '@media (hover: none) { .conversation [' + ATR_RESOLVER + '] { opacity: 1; pointer-events: auto; } }\n' +
      '.conversation [' + ATR_RESOLVER + ']:hover:not(:disabled) { background: rgb(89, 137, 208); color: #ffffff; }\n' +
      '.conversation [' + ATR_RESOLVER + ']:disabled { opacity: 0.5 !important; cursor: default; }\n' +
      '#' + ID_AVISO_BREVE + ' { position: fixed; z-index: 2147483000; left: 16px; bottom: 16px; max-width: min(420px, calc(100vw - 32px));' +
      ' display: flex; align-items: center; gap: 4px; padding: 10px 14px; border-radius: 10px; font-size: 13px; line-height: 1.4;' +
      ' background: #111827; color: #f9fafb; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25); }\n' +
      '#' + ID_AVISO_BREVE + ' button { background: transparent; border: 0; padding: 0 2px; color: #93c5fd; font: inherit; font-weight: 600;' +
      ' text-decoration: underline; cursor: pointer; }\n' +
      cssPestanas() +
      cssBandeja()
    );
  }

  /**
   * 6. Pestañas. Las cuatro no caben en una línea de 340 px (ChatList.vue: w-[340px]): la fila pasa a
   * envolver (dos renglones) en vez de desbordar. El orden visual lo pone `order` (las nuestras van al final del <ul>,
   * fuera del fragmento de Vue). Los colores de Chatwoot salen de sus variables (_next-colors.scss: `--slate-11` es
   * «96 100 108», `--alpha-1` es «215, 215, 215, 0.22»), con un valor de respaldo.
   */
  function cssPestanas() {
    var caja = '[' + ATR_PESTANAS + '="1"]';
    var mandaPropia = '.conversations-list-wrap[' + ATR_PESTANA + ']';
    var propia = 'li[data-negocio-propia]';
    var e = '#' + PESTANAS.espera.id;
    var ia = '#' + PESTANAS.ia.id;
    var todos = '#' + PESTANAS.todos.id;
    return (
      caja + ' { height: auto !important; }\n' +
      caja + ' > ul { display: flex !important; flex-wrap: wrap !important; column-gap: 0.875rem !important; row-gap: 0 !important;' +
      ' flex: 1 1 auto !important; min-width: 0 !important; max-width: 100% !important; }\n' +
      caja + ' > ul > li { margin-left: 0 !important; margin-right: 0 !important; }\n' +
      caja + ' > ul > li > a { padding-top: 0.4375rem !important; padding-bottom: 0.4375rem !important; }\n' +
      NATIVAS_OCULTAS.map(function (n) { return 'li[' + ATR_NATIVA + '="' + n + '"]'; }).join(', ') + ' { display: none !important; }\n' +
      'li[' + ATR_NATIVA + '="me"] { order: 0; }\n' + e + ' { order: 1; }\n' + ia + ' { order: 2; }\n' + todos + ' { order: 3; }\n' +
      // Las nuestras: la forma la dan las clases copiadas de la nativa; esto es el respaldo y el color.
      propia + ' > a { position: relative; display: flex; align-items: center; white-space: nowrap; cursor: pointer; }\n' +
      propia + ' > a::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0.0625rem; height: 0.125rem; border-radius: 999em; opacity: 0; }\n' +
      propia + ' [data-punto] { display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 999em; margin-right: 0.375rem; flex-shrink: 0; }\n' +
      propia + '[data-activa="1"] > a { color: rgb(var(--slate-12, 28 32 36)) !important; }\n' +
      e + '[data-activa="1"] > a::after { background-color: ' + PESTANAS.espera.color + ' !important; opacity: 1 !important; }\n' +
      ia + '[data-activa="1"] > a::after { background-color: ' + PESTANAS.ia.color + ' !important; opacity: 1 !important; }\n' +
      // «Todos», sin color propio: activa se ve como la nativa activa (TabsItem.vue: text-n-blue-11, after:bg-n-brand,
      // chapa bg-n-blue-3; n-brand es #2781F6 en theme/colors.js).
      todos + '[data-activa="1"] > a { color: rgb(var(--blue-11, 8 109 224)) !important; }\n' +
      todos + '[data-activa="1"] > a::after { background-color: #2781F6 !important; opacity: 1 !important; }\n' +
      todos + '[data-activa="1"] [data-chapa] { background-color: rgb(var(--blue-3, 233 243 255)) !important; color: rgb(var(--blue-11, 8 109 224)) !important; }\n' +
      // El número, de su color cuando hay algo (Marketing: «no son muy visibles»). Texto oscuro sobre ámbar y blanco
      // sobre un morado un punto más oscuro que el de la marca (contraste ≥ 4,5).
      e + ' [data-chapa][data-hay="1"] { background-color: ' + PESTANAS.espera.color + ' !important; color: #1c1917 !important; }\n' +
      ia + ' [data-chapa][data-hay="1"] { background-color: rgb(94, 117, 151) !important; color: #ffffff !important; }\n' +
      // Mientras manda una propia, Mías (la única nativa a la vista) no parece activa: nunca dos activas a la vez.
      mandaPropia + ' li[' + ATR_NATIVA + '] > a { color: rgb(var(--slate-11, 96 100 108)) !important; }\n' +
      mandaPropia + ' li[' + ATR_NATIVA + '] > a::after { opacity: 0 !important; }\n' +
      mandaPropia + ' li[' + ATR_NATIVA + '] > a > div { background-color: rgba(var(--alpha-1, 127, 127, 127, 0.16)) !important; color: rgb(var(--slate-10, 128 131 141)) !important; }\n' +
      // 9. Filtros (req. 14): la fila bajo las pestañas, las chapas con ✕, la pestaña que no se puede combinar y la
      // chapa de Mías con fecha (la nativa cuenta sin fecha: se tapa).
      '#' + ID_FILTROS + ' { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; padding: 0.375rem 0.75rem; font-size: 0.75rem; line-height: 1rem;' +
      ' border-bottom: 1px solid rgb(var(--border-weak, 234 234 234)); }\n' +
      // F5: el aspecto de los desplegables es el común de cargador.js (`negocio-select`); aquí solo cómo se reparten la fila.
      '#' + ID_FILTROS + ' select { flex: 1 1 8rem; width: auto; min-width: 0; }\n' +
      '#' + ID_FILTROS + ' [hidden] { display: none !important; }\n' +
      '#' + ID_FILTROS + ' [data-chapas] { display: contents; }\n' +
      '#' + ID_FILTROS + ' [data-chapa-filtro] { display: inline-flex; align-items: center; gap: 0.125rem; max-width: 100%; min-width: 0; min-height: 1.5rem; padding: 0.125rem 0.125rem 0.125rem 0.5625rem;' +
      ' border-radius: 0.75rem; background: rgba(39, 129, 246, 0.16); color: inherit; font-weight: 500; }\n' +
      '#' + ID_FILTROS + ' [data-chapa-filtro] > span { min-width: 0; overflow-wrap: anywhere; }\n' +
      '#' + ID_FILTROS + ' [data-chapa-filtro] > button { flex: none; }\n' +
      '#' + ID_FILTROS + ' [data-chapa-filtro] button { width: 1.25rem; height: 1.25rem; padding: 0; border: 0; border-radius: 999em; background: transparent;' +
      ' color: inherit; font-size: 0.6875rem; line-height: 1; cursor: pointer; }\n' +
      '#' + ID_FILTROS + ' [data-chapa-filtro] button:hover { background: rgba(127, 127, 127, 0.25); }\n' +
      propia + '[data-desactivada="1"] > a { opacity: 0.45; cursor: not-allowed !important; }\n' +
      // en una línea sin IA no está «La lleva la IA» (sigue en el DOM) y la fila de filtros lo dice, discreto.
      propia + '[data-oculta="1"] { display: none !important; }\n' +
      '#' + ID_FILTROS + ' [data-aviso-linea] { max-width: 100%; min-width: 0; overflow-wrap: anywhere;' +
      ' color: rgb(var(--slate-11, 96 100 108)); }\n' +
      '[' + ATR_FECHA + '] li[' + ATR_NATIVA + '="me"] > a > div:not([data-negocio-chapa-mias]) { display: none !important; }\n'
    );
  }

  function asegurarEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var st = document.createElement('style');
    st.id = ID_ESTILO;
    st.textContent = css();
    (document.head || document.documentElement).appendChild(st);
  }

  // ───────────────────────────── 1. IA en este chat ─────────────────────────────

  /** La conversación abierta, por la ruta de Chatwoot (conversation.routes.js e inbox/routes.js). */
  function conversacionActual() {
    var m = /^\/app\/accounts\/(\d+)\/(?:.*\/)?(?:conversations|inbox-view\/conversation)\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? { cuenta: m[1], id: m[2], clave: m[1] + '/' + m[2] } : null;
  }

  /** La fila de botones de la caja de respuesta (ReplyBottomPanel.vue): `.left-wrap` junto a `.right-wrap` con «Enviar». */
  function sitioDelChat() {
    var izquierdas = document.querySelectorAll('.left-wrap');
    for (var i = 0; i < izquierdas.length; i++) {
      var izq = izquierdas[i];
      var padre = izq.parentElement;
      if (!padre) continue;
      var derecha = null;
      for (var k = 0; k < padre.children.length; k++) {
        if (padre.children[k].classList.contains('right-wrap')) derecha = padre.children[k];
      }
      if (!derecha || !derecha.querySelector('button[type="submit"]')) continue;
      var icono = izq.querySelector('.i-ph-whatsapp-logo');
      var whatsapp = icono ? icono.closest('button') : null;
      if (whatsapp && whatsapp.parentElement !== izq) whatsapp = null;
      return { fila: izq, whatsapp: whatsapp };
    }
    return null;
  }

  var chat = { clave: null, estado: 'desconocido', info: null, trabajando: false, pedido: 0 };
  var avisoSinSitio = false;

  var ICONO_IA =
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
    ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="2"/>' +
    '<path d="M12 8V4"/><circle cx="12" cy="3" r="1"/><path d="M9 13v2"/><path d="M15 13v2"/></svg>';

  /** el estado que se enseña. En una línea sin IA según el CRM, «sin-ia» aunque tenga bot o etiqueta. */
  function estadoChat() {
    if (chat.info && chat.info.bandeja && !tieneIa(chat.info.bandeja)) return 'sin-ia';
    return chat.estado;
  }

  function pintarChat() {
    var b = document.getElementById(ID_CHAT);
    if (!b) return;
    var e = estadoChat();
    var t = TEXTOS[e] || TEXTOS.desconocido;
    ponerAtributo(b, 'data-estado', e);
    var desactivado = chat.trabajando || !t.pulsable;
    if (b.disabled !== desactivado) b.disabled = desactivado;
    b.style.opacity = t.pulsable || chat.trabajando ? '' : '0.6';
    var texto = b.querySelector('[data-texto]');
    var punto = b.querySelector('[data-punto]');
    ponerTexto(texto, chat.trabajando ? 'IA…' : t.texto);
    punto.style.background = t.color || 'transparent';
    punto.style.border = t.color ? '0' : '1.5px solid #9ca3af';
    var titulo = t.titulo;
    ponerAtributo(b, 'title', titulo);
    ponerAtributo(b, 'aria-label', titulo);
    pintarContinua();
  }

  /**
   * Lo que enseña el botón según el estado REAL (no solo la etiqueta), como «Que siga la IA» de una instalación real:
   *  encendida  sin `ia-apagada`, la bandeja con su bot y la conversación no está abierta por una persona;
   *  apagada    con `ia-apagada`;
   *  persona    sin la etiqueta pero `open`: la lleva una persona y la IA no contesta;
   *  sin-bot    la bandeja no tiene el Agent Bot (apagado general «IA de WhatsApp»): gris, no se pulsa.
   * sin-ia: la línea no tiene IA según el CRM (`bandejasIa`): gris, no se pulsa (ver estadoChat).
   */
  var TEXTOS = {
    encendida: { texto: 'IA encendida', color: '#5989d0', pulsable: true, titulo: 'IA encendida en esta conversación. Pulsa para apagarla.' },
    apagada: { texto: 'IA apagada', color: '#a66b11', pulsable: true, titulo: 'IA apagada en esta conversación. Pulsa para encenderla.' },
    persona: { texto: 'IA en pausa', color: '#9ca3af', pulsable: true, titulo: 'IA en pausa: una persona lleva esta conversación. Pulsa para apagar la IA del todo.' },
    'sin-bot': { texto: 'IA apagada en la línea', color: '', pulsable: false, titulo: 'La IA está apagada en toda esta línea. Administración la enciende desde «IA de WhatsApp», en el menú.' },
    // la línea no tiene IA (fuera de `bandejasIa` del CRM): no hay nada que encender.
    'sin-ia': { texto: 'Sin IA en esta línea', color: '', pulsable: false, titulo: LINEA_SOLO_ASESORAS + ': aquí no hay IA.' },
    error: { texto: 'IA ?', color: '', pulsable: false, titulo: 'No pudimos saber si la IA está encendida. Recarga la página.' },
    desconocido: { texto: 'IA ?', color: '', pulsable: false, titulo: 'Comprobando si la IA está encendida…' },
  };

  function rutaDe(c) {
    return '/api/v1/accounts/' + c.cuenta + '/conversations/' + c.id;
  }

  /** Si la bandeja tiene el Agent Bot (lo puede leer cualquier agente: InboxPolicy#agent_bot?). Un minuto en memoria. */
  var bots = {};
  function botDe(cuenta, bandeja) {
    var guardado = bots[cuenta + '/' + bandeja];
    if (guardado && guardado.hasta > Date.now()) return Promise.resolve(guardado.tiene);
    return chatwoot('GET', '/api/v1/accounts/' + cuenta + '/inboxes/' + bandeja + '/agent_bot').then(function (j) {
      var tiene = !!(j && j.agent_bot && j.agent_bot.id);
      bots[cuenta + '/' + bandeja] = { tiene: tiene, hasta: Date.now() + 60000 };
      return tiene;
    });
  }

  /**
   * Etiquetas, estado y bandeja de la conversación, y si la bandeja tiene bot: todo medido en Chatwoot. F5 (
   * lentitud): las etiquetas vienen en la misma conversación (`labels` de GET …/conversations/:id); solo si no vienen se
   * piden aparte. Antes eran dos peticiones por cada conversación abierta.
   */
  function leerEstado(c) {
    return chatwoot('GET', rutaDe(c)).then(function (conv) {
      conv = conv || {};
      return Array.isArray(conv.labels) ? [conv.labels.map(String), conv] : etiquetasDe(c).then(function (l) { return [l, conv]; });
    }).then(function (r) {
      var conv = r[1];
      var bandeja = conv.inbox_id;
      return (bandeja ? botDe(c.cuenta, bandeja) : Promise.resolve(true)).then(function (tieneBot) {
        var info = { apagada: r[0].indexOf(ETIQUETA) >= 0, status: String(conv.status || ''), tieneBot: tieneBot, bandeja: bandeja ? String(bandeja) : null };
        info.estado = !info.tieneBot ? 'sin-bot' : info.apagada ? 'apagada' : info.status === 'open' ? 'persona' : 'encendida';
        return info;
      });
    });
  }

  function etiquetasDe(c) {
    return chatwoot('GET', '/api/v1/accounts/' + c.cuenta + '/conversations/' + c.id + '/labels').then(function (j) {
      return Array.isArray(j.payload) ? j.payload.map(String) : [];
    });
  }

  /** El estado se le pregunta a Chatwoot (nunca se recuerda): la etiqueta `ia-apagada` en la conversación. */
  function cargarChat() {
    var c = conversacionActual();
    if (!c || !sesion()) return Promise.resolve();
    var pedido = ++chat.pedido;
    return leerEstado(c).then(
      function (info) {
        if (pedido !== chat.pedido || chat.clave !== c.clave) return;
        chat.info = info;
        chat.estado = info.estado;
        pintarChat();
      },
      function (err) {
        if (pedido !== chat.pedido || chat.clave !== c.clave) return;
        chat.estado = 'error';
        log('no se pudo leer las etiquetas de la conversación ' + c.id + ': ' + err.message);
        pintarChat();
      }
    );
  }

  // Rol en la cuenta de la URL: solo un `administrator` ve Carpetas, Equipos, Canales y Ajustes.
  // Una lectura por cuenta: si falla no se reintenta en bucle (el observador despierta a menudo); se
  // vuelve a pedir al cambiar de cuenta o al recargar la página.
  var rol = { cuenta: null, pidiendo: false };
  /** /api/v1/profile, una petición compartida por el rol y la asignación (8); si falla, se vuelve a pedir la próxima vez. */
  var perfilPromesa = null;
  function leerPerfil() {
    if (!perfilPromesa) {
      perfilPromesa = chatwoot('GET', '/api/v1/profile').then(null, function (err) {
        perfilPromesa = null;
        throw err;
      });
    }
    return perfilPromesa;
  }
  function asegurarRol() {
    var m = /^\/app\/accounts\/(\d+)/.exec(window.location.pathname);
    var cuenta = m ? Number(m[1]) : null;
    if (cuenta === null || rol.pidiendo || rol.cuenta === cuenta) return;
    rol.pidiendo = true;
    leerPerfil().then(
      function (p) {
        var a = (p.accounts || []).filter(function (x) { return Number(x.id) === cuenta; })[0];
        var admin = (a ? a.role : p.role) === 'administrator';
        if (admin) document.documentElement.setAttribute(ATR_ADMIN, '1');
        else document.documentElement.removeAttribute(ATR_ADMIN);
        rol.cuenta = cuenta;
        rol.pidiendo = false;
      },
      function (err) {
        document.documentElement.removeAttribute(ATR_ADMIN);
        rol.cuenta = cuenta;
        rol.pidiendo = false;
        log('no se pudo leer el rol (' + err.message + '): Carpetas, Equipos, Canales y Ajustes siguen ocultos');
      }
    );
  }

  var nombrePersona = null;
  function quienSoy() {
    if (nombrePersona) return Promise.resolve(nombrePersona);
    return chatwoot('GET', '/api/v1/profile').then(
      function (p) {
        nombrePersona = String(p.available_name || p.display_name || p.name || '').trim() || null;
        return nombrePersona;
      },
      function () { return null; }
    );
  }

  function cambiarChat() {
    var c = conversacionActual();
    if (!c || chat.trabajando) return;
    var estado = estadoChat();
    var apagar = estado === 'encendida' || estado === 'persona';
    if (!apagar && estado !== 'apagada') return;
    // Encender en una conversación abierta (la lleva una persona): además, vuelve a la IA (`pending`).
    var retoma = !apagar && !!chat.info && chat.info.status === 'open';
    // (responsable: «quita estas alertas, simplemente actívalo y desactívalo»): sin confirmación; la nota
    // privada deja quién lo hizo y el botón vuelve a pulsarse para deshacerlo.
    chat.trabajando = true;
    pintarChat();
    var base = rutaDe(c);
    // Se relee justo antes de escribir: Chatwoot sustituye la lista entera de etiquetas.
    etiquetasDe(c)
      .then(function (etiquetas) {
        var tiene = etiquetas.indexOf(ETIQUETA) >= 0;
        if (tiene === apagar) return false; // ya estaba así: no se escribe ni se deja nota
        var nuevas = apagar
          ? etiquetas.concat([ETIQUETA])
          : etiquetas.filter(function (x) { return x !== ETIQUETA; });
        return chatwoot('POST', base + '/labels', { labels: nuevas }).then(function () { return true; });
      })
      .then(function (cambio) {
        if (!cambio) return null;
        // la etiqueta ya cambió en Chatwoot; el CRM lo coteja y lo deja en su auditoría con quién, IP y equipo.
        // Sin esperar ni avisar si falla: la nota privada sigue siendo la constancia en Chatwoot.
        if (API_TRAZA_IA_CHAT) {
          crm('POST', API_TRAZA_IA_CHAT, { conversacion: Number(c.id), encendida: !apagar, retoma: retoma }).catch(function (err) {
            log('el CRM no registró el cambio de «IA en este chat» (' + err.message + ')');
          });
        }
        return quienSoy().then(function (nombre) {
          var quien = nombre ? nombre : 'quien firma esta nota';
          var nota = apagar
            ? 'IA apagada en este chat por ' + quien + ' (botón «IA» de la caja de respuesta).'
            : 'IA encendida otra vez en este chat por ' + quien + ' (botón «IA» de la caja de respuesta)' + (retoma ? '; la IA retoma la conversación.' : '.');
          return chatwoot('POST', base + '/messages', { content: nota, private: true, message_type: 'outgoing' }).catch(function (err) {
            throw new Error('la etiqueta cambió, pero no se pudo dejar la nota privada (' + err.message + ')');
          });
        });
      })
      .then(function (nota) {
        if (!nota || !retoma) return null;
        // Que siga la IA: la conversación vuelve a `pending` (la del bot), con la sesión de quien pulsa.
        return chatwoot('POST', base + '/toggle_status', { status: 'pending' }).catch(function (err) {
          throw new Error('la IA quedó encendida, pero la conversación no volvió a la IA (' + err.message + ')');
        });
      })
      .catch(function (err) {
        log('no se pudo ' + (apagar ? 'apagar' : 'encender') + ' la IA en la conversación ' + c.id + ': ' + err.message);
        try { window.alert('No pudimos ' + (apagar ? 'apagar' : 'encender') + ' la IA en esta conversación. Recarga la página y vuelve a intentarlo. (Detalle: ' + err.message + ')'); } catch (e) { /* nada */ }
      })
      .then(function () {
        chat.trabajando = false;
        return cargarChat(); // el estado se mide después, no se supone
      })
      .then(pintarChat);
  }

  function crearBotonChat() {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = ID_CHAT;
    b.innerHTML = ICONO_IA + '<span data-texto></span><span data-punto role="img"></span>';
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      cambiarChat();
    });
    return b;
  }

  function asegurarChat() {
    var c = conversacionActual();
    var b = document.getElementById(ID_CHAT);
    if (!c) {
      if (b) b.remove();
      var bc = document.getElementById(ID_CONTINUA);
      if (bc) bc.remove();
      chat.clave = null;
      return;
    }
    var s = sitioDelChat();
    if (!s) {
      if (!avisoSinSitio) log('no encuentro la caja de respuesta (.left-wrap junto a .right-wrap): no pongo el botón de la IA');
      avisoSinSitio = true;
      return;
    }
    avisoSinSitio = false;
    if (!b) b = crearBotonChat();
    // Junto al de plantillas de WhatsApp; si no lo hay (nota privada, bandeja sin plantillas), al final.
    if (s.whatsapp) {
      if (s.whatsapp.nextSibling !== b) s.fila.insertBefore(b, s.whatsapp.nextSibling);
    } else if (b.parentElement !== s.fila) {
      s.fila.appendChild(b);
    }
    asegurarContinua(b);
    if (chat.clave !== c.clave) {
      chat.clave = c.clave;
      chat.estado = 'desconocido';
      chat.info = null;
      chat.trabajando = false;
      pintarChat();
      cargarChat();
    } else {
      pintarChat();
    }
  }

  // ───────────────────────────── 5. La IA continúa ─────────────────────────────

  /** Lo que dijo el CRM (`activo`) y si hay una petición en curso. Nada se recuerda del resultado: se vuelve a leer el estado. */
  var continua = { activo: false, trabajando: false, clave: null, preguntado: false };

  /** Una vez por página (con sesión: si se entra después de cargar el script, al llegar a una conversación). */
  function cargarContinua() {
    if (!API_CONTINUA || !sesion() || continua.preguntado) return Promise.resolve();
    continua.preguntado = true;
    return crm('GET', API_CONTINUA).then(
      function (j) {
        continua.activo = !!(j && j.activo === true);
        asegurar();
      },
      function (e) {
        continua.activo = false;
        log('el CRM no dijo si «La IA continúa» está encendida (' + e.message + '): no pongo el botón');
      }
    );
  }

  /** Justo después de «IA encendida»; solo con el CRM encendido. Fuera de una conversación, ni uno ni otro. */
  function asegurarContinua(botonChat) {
    var b = document.getElementById(ID_CONTINUA);
    if (!continua.preguntado) cargarContinua();
    if (!continua.activo) {
      if (b) b.remove();
      return;
    }
    if (!b) b = crearBotonContinua();
    if (botonChat.nextSibling !== b) botonChat.parentElement.insertBefore(b, botonChat.nextSibling);
    pintarContinua();
  }

  function crearBotonContinua() {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = ID_CONTINUA;
    b.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
      ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg><span data-texto></span>';
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      pulsarContinua();
    });
    return b;
  }

  function pintarContinua() {
    var b = document.getElementById(ID_CONTINUA);
    if (!b) return;
    // Con la IA apagada en la línea, en una línea sin IA o sin saber el estado no se ofrece: la conversación
    // quedaría sin nadie.
    var e = estadoChat();
    var pulsable = !continua.trabajando && (e === 'encendida' || e === 'apagada' || e === 'persona');
    if (b.disabled !== !pulsable) b.disabled = !pulsable;
    ponerAtributo(b, 'aria-busy', continua.trabajando ? 'true' : 'false');
    ponerTexto(b.querySelector('[data-texto]'), continua.trabajando ? 'Un momento…' : 'La IA continúa');
    var titulo = e === 'sin-ia'
      ? LINEA_SOLO_ASESORAS + ': «La IA continúa» no está disponible.'
      : e === 'sin-bot'
        ? 'La IA está apagada en toda esta línea: «La IA continúa» no está disponible.'
        : 'La IA retoma esta conversación y responde si el cliente está esperando.';
    ponerAtributo(b, 'title', titulo);
    ponerAtributo(b, 'aria-label', titulo);
  }

  /** Un aviso corto abajo a la derecha (no tapa «Enviar» ni mueve la caja de respuesta). */
  var relojAviso = null;
  function avisoContinua(texto) {
    var a = document.getElementById(ID_AVISO_CONTINUA);
    if (!a) {
      a = document.createElement('div');
      a.id = ID_AVISO_CONTINUA;
      a.setAttribute('role', 'status');
      document.body.appendChild(a);
    }
    a.textContent = texto;
    if (relojAviso) clearTimeout(relojAviso);
    relojAviso = setTimeout(function () {
      var x = document.getElementById(ID_AVISO_CONTINUA);
      if (x) x.remove();
    }, 8000);
  }

  function pulsarContinua() {
    var c = conversacionActual();
    if (!c || continua.trabajando || !API_CONTINUA) return;
    // (responsable): sin confirmación; el doble clic lo frena `continua.trabajando` y, en el agente, el candado.
    continua.trabajando = true;
    continua.clave = c.clave;
    pintarContinua();
    crm('POST', API_CONTINUA, { conversacion: Number(c.id) })
      .then(
        function (j) {
          avisoContinua('La IA continúa: ' + (j && j.mensaje ? j.mensaje : 'hecho.'));
        },
        function (err) {
          log('«La IA continúa» falló en la conversación ' + c.id + ': ' + err.message);
          try { window.alert('La IA no pudo continuar: ' + err.message); } catch (e) { /* nada */ }
        }
      )
      .then(function () {
        continua.trabajando = false;
        pintarContinua();
        return cargarChat(); // el estado se mide después, no se supone
      });
  }

  // ───────────────────────────── 2. IA de WhatsApp (general) ─────────────────────────────

  /**
   * `lineas`: lo de /interruptores (las líneas con interruptor y si están encendidas: el punto del menú).
   * `detalle`: lo de /lineas (req. 05): las líneas con interruptor, con identificación, conexión, agente de IA e interruptor.
   * Sin `detalle` (CRM sin la ruta o caído) el panel enseña `lineas` como antes y dice por qué.
   * `bandejasIa`: las bandejas con IA según el CRM (ids como texto); null = no se sabe o el CRM no restringe.
   */
  var general = { lineas: null, puedeCambiar: false, abierto: false, confirmando: null, trabajando: false, mensaje: '', visto: false, detalle: null, errorDetalle: '', bandejasIa: null, atajos: null, bandeja: null, respondio: false };

  /** si la IA trabaja en esa bandeja según el CRM. Sin saberlo (o sin bandeja), sí: como antes. */
  function tieneIa(bandeja) {
    var b = general.bandejasIa;
    return !b || bandeja === null || bandeja === undefined || b.indexOf(String(bandeja)) >= 0;
  }

  /** Req. 05: el detalle de las líneas. Lo que diga de un interruptor manda también en el punto del menú (es lo más nuevo). */
  function cargarLineas() {
    if (!API_LINEAS || !sesion()) return Promise.resolve();
    return crm('GET', API_LINEAS).then(
      function (j) {
        general.detalle = j && Array.isArray(j.lineas) ? j : null;
        general.errorDetalle = general.detalle ? '' : 'respuesta sin líneas';
        if (general.detalle) {
          general.puedeCambiar = !!j.puedeCambiar;
          (general.lineas || []).forEach(function (l) {
            var d = general.detalle.lineas.filter(function (x) { return x.bandeja === l.bandeja; })[0];
            if (d && d.interruptor) l.encendido = !!d.interruptor.encendido;
          });
        }
        pintarMenu();
      },
      function (e) {
        general.detalle = null;
        general.errorDetalle = e.message;
        log('el CRM no dio el detalle de las líneas (' + e.message + '): enseño solo los interruptores');
        pintarMenu();
      }
    );
  }

  /** lo que eligió el negocio en el CRM para la bandeja; null si el CRM no lo dice (todo como antes). */
  function leerBandeja(b) {
    if (!b || typeof b !== 'object') return null;
    return {
      orden: typeof b.orden === 'string' ? b.orden : null,
      fichaAbierta: b.fichaAbierta !== false,
      carpetas: b.carpetas === 'encendido' || b.carpetas === 'simular' ? b.carpetas : 'apagado',
    };
  }

  function cargarGeneral() {
    if (!API_CRM || !sesion()) return Promise.resolve();
    return crm('GET', API_CRM).then(
      function (j) {
        general.lineas = Array.isArray(j.lineas) ? j.lineas : [];
        general.puedeCambiar = !!j.puedeCambiar;
        general.bandejasIa = Array.isArray(j.bandejasIa) ? j.bandejasIa.map(String) : null;
        general.atajos = leerAtajos(j.atajos);
        general.bandeja = leerBandeja(j.bandeja);
        // para pintar los atajos al instante la próxima vez (lo mismo que mandó el CRM; sin datos de clientes).
        guardarEn('localStorage', CLAVE_CATALOGO, general.atajos ? { atajos: j.atajos, bandeja: j.bandeja || null } : null);
        general.visto = true;
        general.respondio = true;
        asegurarMenu();
        pintarMenu();
        // con lo que dice el CRM, las pestañas y el botón del chat de una línea sin IA.
        asegurarPestanas();
        pintarChat();
        asegurarPanelFicha(); // : ya se sabe si el negocio la quiere abierta
      },
      function (e) {
        if (general.visto) {
          general.lineas = null;
          general.mensaje = 'No pudimos consultar el estado de la IA. Recarga la página. (Detalle: ' + e.message + ')';
        } else {
          log('el CRM no dio el estado de la IA de WhatsApp (' + e.message + '): no pongo el interruptor general');
        }
        general.respondio = true; // : sin respuesta del CRM, la ficha se abre como siempre
        pintarMenu();
        asegurarPanelFicha();
      }
    );
  }

  function cambiarGeneral(linea) {
    if (general.trabajando) return;
    var encender = !linea.encendido;
    general.trabajando = true;
    general.mensaje = '';
    pintarMenu();
    crm('POST', API_CRM + '/' + encodeURIComponent(linea.bandeja), { encendido: encender })
      .then(function (j) {
        linea.encendido = !!j.encendido;
        general.confirmando = null;
        general.mensaje = linea.nombre + (linea.encendido
          ? ': IA encendida, contesta primero.'
          : ': IA apagada, contesta el equipo.' + (j.abiertas ? ' ' + j.abiertas + ' conversaciones pasaron a contact center.' : ''));
      })
      .catch(function (e) {
        general.mensaje = 'No pudimos ' + (encender ? 'encender' : 'apagar') + ' la IA de ' + linea.nombre + '. Vuelve a intentarlo. (Detalle: ' + e.message + ')';
      })
      .then(function () {
        general.trabajando = false;
        pintarMenu();
        // Medido otra vez: el punto del menú y, con el panel abierto, cada línea (req. 05: las demás siguen igual).
        return cargarGeneral().then(function () { if (general.abierto) return cargarLineas(); });
      });
  }

  /**
   * La lista de arriba del menú y un grupo de modelo. MEDIDO en producción: el
   * encabezado de un grupo con hijos es un DIV (`div[name="Contacts"]`) y el de uno sin hijos un A
   * (`a[name="Inbox"]`); las hojas son `li[name=…]` (hay una hoja «Settings» dentro de Captain y de
   * Portales). Por eso: atributo sin etiqueta y SOLO los hijos directos de los <li> de arriba
   * (`aside nav > ul > li > [name=…]`, Sidebar.vue). Se prefiere un grupo VISIBLE (Contactos va
   * oculto, y Mi bandeja también): Ajustes, Informes, Mi bandeja, Conversaciones y, en último caso,
   * Contactos; uno oculto solo sirve de respaldo si no hay ninguno visible.
   */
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

  /** Las clases del encabezado de modelo SIN su estado (activo o con hijo activo): el nuestro, como uno inactivo. */
  var CLASES_DE_ESTADO = ['text-n-slate-12', 'text-n-slate-11', 'bg-n-alpha-2', 'font-medium', 'hover:bg-n-alpha-2'];
  function clasesInactivas(cabecera) {
    var base = String((cabecera && cabecera.className) || '').split(/\s+/).filter(function (c) {
      return c && CLASES_DE_ESTADO.indexOf(c) < 0;
    });
    return base.concat(['text-n-slate-11', 'hover:bg-n-alpha-2']).join(' ');
  }

  var ICONO_GENERAL =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v10"/>' +
    '<path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg>';

  function crearMenu(m) {
    var li = document.createElement('li');
    li.id = ID_MENU;
    li.className = m.modelo.className;
    li.innerHTML =
      '<a role="button" href="#" class="' + clasesInactivas(m.cabecera) + '">' +
      '<div class="relative flex items-center gap-2">' + ICONO_GENERAL + '</div>' +
      '<div class="flex items-center gap-1.5 flex-grow justify-between min-w-0 flex-1">' +
      '<span class="truncate text-body-main">IA de WhatsApp</span>' +
      '<span data-estado role="img" style="width:9px;height:9px;border-radius:9999px;flex-shrink:0;display:inline-block"></span>' +
      '</div></a>' +
      '<div data-panel style="display:none;margin:2px 4px 6px 30px;padding:8px 10px;border-radius:8px;font-size:12.5px;line-height:1.4" class="bg-n-alpha-2 text-n-slate-12"></div>';
    li.querySelector('a').addEventListener('click', function (e) {
      e.preventDefault();
      general.abierto = !general.abierto;
      general.confirmando = null;
      if (general.abierto) {
        general.mensaje = '';
        cargarGeneral();
        cargarLineas();
      }
      pintarMenu();
    });
    m.lista.appendChild(li);
    pintarMenu();
  }

  function boton(texto, fondo, color, alPulsar) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = texto;
    b.style.cssText = 'margin:6px 6px 0 0;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ' +
      (fondo === 'transparent' ? 'currentColor' : fondo) + ';background:' + fondo + ';color:' + color;
    b.disabled = general.trabajando;
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); alPulsar(); });
    return b;
  }

  function punto(encendido) {
    var s = document.createElement('span');
    s.style.cssText = 'width:8px;height:8px;border-radius:9999px;display:inline-block;margin-right:6px;' +
      (encendido ? 'background:#5989d0;border:1px solid #5989d0' : 'background:transparent;border:1.5px solid #9ca3af');
    return s;
  }

  /** Los botones del interruptor de una línea `{bandeja, nombre, encendido}`, con su confirmación. Solo administradores. */
  function controles(fila, l) {
    if (!general.puedeCambiar) return;
    if (general.confirmando === l.bandeja) {
      var aviso = document.createElement('div');
      aviso.textContent = l.encendido
        ? '¿Apagar la IA en esta línea? Las conversaciones que lleva la IA pasan a contact center. Las demás líneas no cambian.'
        : '¿Encender la IA en esta línea? Contestará primero a quien escriba de nuevo; las abiertas siguen con el equipo. Las demás líneas no cambian.';
      fila.appendChild(aviso);
      fila.appendChild(boton(general.trabajando ? 'Un momento…' : l.encendido ? 'Sí, apagar' : 'Sí, encender', l.encendido ? '#a66b11' : '#5989d0', '#fff', function () { cambiarGeneral(l); }));
      fila.appendChild(boton('Cancelar', 'transparent', 'inherit', function () { general.confirmando = null; pintarMenu(); }));
    } else {
      var b = boton(l.encendido ? 'Apagar' : 'Encender', 'transparent', 'inherit', function () { general.confirmando = l.bandeja; general.mensaje = ''; pintarMenu(); });
      b.style.margin = '0 0 0 8px';
      b.style.padding = '1px 8px';
      b.setAttribute('aria-label', (l.encendido ? 'Apagar' : 'Encender') + ' la IA de ' + l.nombre);
      fila.appendChild(b);
    }
  }

  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  /** Epoch s → «10-nov 10:14», hora del negocio (zona de `config.js` del panel; sin él, America/Bogota), sin depender del idioma del navegador. */
  function fechaNegocio(t) {
    if (!t) return '';
    var v = {};
    new Intl.DateTimeFormat('en-US', { timeZone: (window.BIZZ_CONFIG && window.BIZZ_CONFIG.zonaHoraria) || 'America/Bogota', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date(Number(t) * 1000)).forEach(function (x) { v[x.type] = x.value; });
    var dos = function (n) { return (n < 10 ? '0' : '') + n; };
    return Number(v.day) + '-' + MESES[Number(v.month) - 1] + ' ' + dos(Number(v.hour) % 24) + ':' + dos(Number(v.minute));
  }

  /** Req. 05: el texto y el color del estado de conexión. La regla la da el CRM (`REGLA_ESTADO_CONEXION`). */
  var ESTADOS_CONEXION = {
    conectada: { texto: 'Conectada', color: '#5989d0' },
    revisar: { texto: 'Revisar conexión', color: '#a66b11' },
    'sin-actividad': { texto: 'Sin actividad', color: '#d97706' },
    'sin-medida': { texto: 'No se pudo medir', color: '#9ca3af' },
  };
  function textoConexion(c) {
    if (c.estado === 'sin-actividad') {
      if (c.desde) return 'Sin actividad desde ' + fechaNegocio(c.desde);
      if (c.exacta && !c.ultimoEntrante) return 'Sin actividad: ningún mensaje entrante';
    }
    return (ESTADOS_CONEXION[c.estado] || ESTADOS_CONEXION['sin-medida']).texto;
  }
  function tituloConexion(c, regla) {
    var medido = 'Medido: ' + (c.motivo || '') +
      ' Último entrante: ' + (c.ultimoEntrante ? fechaNegocio(c.ultimoEntrante) : 'ninguno') + '.' +
      ' Último enviado: ' + (c.ultimoSaliente ? fechaNegocio(c.ultimoSaliente) : 'ninguno') + '.' +
      (c.exacta === false ? ' (Según las conversaciones más recientes.)' : '');
    return (regla ? 'Regla. ' + regla + '\n\n' : '') + medido;
  }

  function renglon(texto, atributo, tenue) {
    var d = document.createElement('div');
    if (atributo) d.setAttribute(atributo, '');
    d.textContent = texto;
    if (tenue) d.style.opacity = '0.8';
    return d;
  }

  /**
   * Req. 05: cada línea con su identificación, conexión, agente de IA, atención inicial e interruptor. Solo textContent.
   * solo las líneas con interruptor (las de IA; hoy, la 304). Un CRM anterior manda todas las
   * bandejas: las que no tienen interruptor no se pintan.
   */
  function pintarDetalle(panel) {
    var det = general.detalle;
    var conInterruptor = (general.lineas || []).map(function (l) { return String(l.bandeja); });
    det.lineas.filter(function (d) { return conInterruptor.indexOf(String(d.bandeja)) >= 0; }).forEach(function (d, i) {
      var tarjeta = document.createElement('div');
      tarjeta.setAttribute('data-linea', d.bandeja);
      tarjeta.style.cssText = 'margin-top:' + (i ? '8px' : '2px') + ';padding-top:' + (i ? '8px' : '0') + ';' +
        (i ? 'border-top:1px solid rgba(128,128,128,.3)' : '');
      var conIa = !!d.agenteIa;
      var cabeza = document.createElement('div');
      cabeza.appendChild(punto(d.interruptor ? d.interruptor.encendido : conIa));
      var nombre = document.createElement('strong');
      nombre.setAttribute('data-nombre', '');
      nombre.textContent = d.nombre;
      cabeza.appendChild(nombre);
      if (d.interruptor) controles(cabeza, { bandeja: d.bandeja, nombre: d.nombre, encendido: !!d.interruptor.encendido });
      tarjeta.appendChild(cabeza);
      tarjeta.appendChild(renglon('En Chatwoot: «' + d.nombreBandeja + '»' + (d.numero ? ' · ' + d.numero : '') + ' · ' + d.canal, 'data-identificacion', true));
      var c = d.conexion || { estado: 'sin-medida', motivo: '' };
      var con = document.createElement('div');
      con.setAttribute('data-conexion', c.estado);
      con.title = tituloConexion(c, det.regla);
      var color = (ESTADOS_CONEXION[c.estado] || ESTADOS_CONEXION['sin-medida']).color;
      var marca = document.createElement('span');
      marca.style.cssText = 'display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:6px;background:' + color;
      con.appendChild(marca);
      con.appendChild(document.createTextNode('Conexión: ' + textoConexion(c)));
      con.style.cursor = 'help';
      tarjeta.appendChild(con);
      tarjeta.appendChild(renglon('IA: ' + (d.agenteIa || (d.agenteIaError ? d.agenteIaError : 'ninguna, atienden las asesoras')), 'data-agente'));
      // Sin leer el bot no se sabe quién contesta primero: no se afirma.
      if (!d.agenteIaError) {
        tarjeta.appendChild(renglon(
          conIa
            ? 'Contesta primero la IA; las asesoras pueden tomar cualquier conversación.'
            : 'Contestan las asesoras, como siempre.',
          'data-atencion', true
        ));
      }
      panel.appendChild(tarjeta);
    });
    var nota = renglon('Cada línea va por separado: encender o apagar la IA de una no cambia las demás. Con la IA apagada, las asesoras siguen atendiendo.', 'data-nota-lineas', true);
    nota.style.cssText += ';margin-top:8px;padding-top:8px;border-top:1px solid rgba(128,128,128,.3)';
    panel.appendChild(nota);
    if (!general.puedeCambiar) {
      var soloAdmin = renglon('Solo administración puede encender o apagar la IA de una línea.', null, true);
      soloAdmin.style.marginTop = '6px';
      panel.appendChild(soloAdmin);
    }
    var hora = renglon('Medido a las ' + fechaNegocio(det.medidoEn).split(' ')[1] + ' (hora local).', 'data-medido', true);
    hora.style.fontSize = '11px';
    panel.appendChild(hora);
  }

  function pintarMenu() {
    var li = document.getElementById(ID_MENU);
    if (!li) return;
    var lineas = general.lineas;
    var chapa = li.querySelector('[data-estado]');
    var encendidas = lineas ? lineas.filter(function (l) { return l.encendido; }).length : 0;
    var valor = !lineas ? 'desconocido' : encendidas === lineas.length && lineas.length ? 'encendida' : encendidas ? 'parcial' : 'apagada';
    chapa.setAttribute('data-valor', valor);
    chapa.setAttribute('aria-label', 'IA de WhatsApp ' + valor);
    var color = valor === 'encendida' ? '#5989d0' : valor === 'parcial' ? '#d97706' : valor === 'apagada' ? '#a66b11' : '';
    chapa.style.background = color || 'transparent';
    chapa.style.border = color ? '1px solid ' + color : '1.5px solid #9ca3af';
    li.querySelector('a').title = 'IA de WhatsApp: ' + valor.toUpperCase() + '. Pulsa para ver cada línea.';
    var panel = li.querySelector('[data-panel]');
    panel.style.display = general.abierto || general.mensaje ? 'block' : 'none';
    panel.innerHTML = '';
    if (general.abierto && general.detalle) {
      pintarDetalle(panel);
    } else if (general.abierto && lineas) {
      lineas.forEach(function (l) {
        var fila = document.createElement('div');
        fila.setAttribute('data-linea', l.bandeja);
        fila.style.marginTop = '4px';
        var nombre = document.createElement('span');
        nombre.textContent = l.nombre + ': ' + (l.encendido ? 'encendida' : 'apagada');
        fila.appendChild(punto(l.encendido));
        fila.appendChild(nombre);
        controles(fila, l);
        panel.appendChild(fila);
      });
      if (general.errorDetalle) {
        var sinDetalle = document.createElement('div');
        sinDetalle.setAttribute('data-sin-detalle', '');
        sinDetalle.style.marginTop = '6px';
        sinDetalle.style.opacity = '0.8';
        sinDetalle.textContent = 'No se pudo medir el estado de conexión de las líneas (' + general.errorDetalle + ').';
        panel.appendChild(sinDetalle);
      }
      if (!general.puedeCambiar) {
        var nota = document.createElement('div');
        nota.style.marginTop = '6px';
        nota.style.opacity = '0.8';
        nota.textContent = 'Solo administración puede encender o apagar la IA de una línea.';
        panel.appendChild(nota);
      }
    }
    if (general.mensaje) {
      var m = document.createElement('div');
      m.setAttribute('role', 'status');
      m.style.marginTop = general.abierto ? '6px' : '0';
      m.textContent = general.mensaje;
      panel.appendChild(m);
    }
  }

  var avisoSinMenu = false;
  function asegurarMenu() {
    if (!general.visto || !general.lineas || general.lineas.length === 0) return;
    if (document.getElementById(ID_MENU)) return;
    var m = menu();
    if (m) {
      avisoSinMenu = false;
      crearMenu(m);
    } else if (!avisoSinMenu) {
      avisoSinMenu = true;
      log('no encuentro el menú de la izquierda (aside nav > ul > li > [name=Settings|Reports|Inbox|Conversation|Contacts]): no pongo «IA de WhatsApp»');
    }
  }

  // ───────────────────────────── 4. Conversaciones sin respuesta ─────────────────────────────

  /**
   * true: el último mensaje que no es actividad (2) ni nota privada es entrante (0) del cliente.
   * false: ya le respondió alguien (saliente 1 o plantilla 3). null: no se sabe con lo que hay en la lista.
   * (pedido del cliente, Marketing: «al marcarla como resuelta, que puedas desmarcarlas de verde»):
   * una conversación resuelta o pospuesta, o de un contacto bloqueado, nunca va en verde.
   */
  function sinRespuesta(conv) {
    if (fueraDeLaLista(conv)) return false;
    var ultimo = ultimoVisible(conv);
    if (!ultimo) return null;
    // (Andrés, Marketing: «muchas veces le escribo gracias, de nada… y nos quedamos una hora ahí dando
    // gracias»): si lo último del cliente es solo cortesía o solo emoji, no espera nada: sin color.
    return Number(ultimo.message_type) === 0 && !esCortesia(ultimo);
  }

  /**
   * un mensaje que es SOLO cortesía («gracias», «ok gracias», «listo», «perfecto», «sí gracias», «gracias a
   * ti», «igualmente»…), SOLO emoji (👍 🙏 ❤️ 😊…) o SOLO un sticker. Si lleva algo más («gracias, ¿y el precio?», «sí»
   * a secas, una foto, un audio), no lo es. Esto solo quita la marca verde de la tarjeta: el número de la pestaña «Espera
   * a una asesora» es del servidor (conversation_type=unattended) y no cambia por esto.
   */
  var FRASES_CORTESIA = [
    'gracias a ustedes', 'gracias a usted', 'gracias a ti', 'muchas gracias', 'mil gracias', 'si gracias', 'ok gracias',
    'de nada', 'muy amable', 'gracias', 'ok', 'okey', 'okay', 'oki', 'listo', 'dale', 'perfecto', 'vale', 'bueno', 'igualmente',
  ].map(function (f) { return f.split(' '); });
  var RE_EMOJI = (function () {
    try {
      return new RegExp('[\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\p{Regional_Indicator}\\u200d\\ufe0f\\u20e3]', 'gu');
    } catch (e) {
      return /[☀-➿‍️]|[\ud83c-\udbff][\udc00-\udfff]/g;
    }
  })();

  /** WhatsApp guarda el sticker como imagen (incoming_message_service_helpers.rb: %w[image sticker] → :image), en webp. */
  function esSticker(a) {
    if (!a || a.file_type !== 'image') return false;
    return a.content_type === 'image/webp' || /^\.?webp$/i.test(String(a.extension || '')) || /\.webp(?:[?#]|$)/i.test(String(a.data_url || ''));
  }

  function esCortesia(m) {
    if (!m) return false;
    var adjuntos = Array.isArray(m.attachments) ? m.attachments : [];
    if (adjuntos.length && !adjuntos.every(esSticker)) return false; // una foto, un audio, un documento: no
    var texto = String(m.content || '');
    if (!texto.trim()) return adjuntos.length > 0; // solo un sticker
    var sinEmoji = texto.replace(RE_EMOJI, '');
    var plano = sinEmoji.toLowerCase();
    try { plano = plano.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* sin normalize: tal cual */ }
    plano = plano.replace(/[^a-z0-9]+/g, ' ').trim();
    if (!plano) return sinEmoji !== texto; // solo emoji (con signos o espacios); solo signos («?») no
    var palabras = plano.split(' ').map(function (w) { return w.replace(/(.)\1+/g, '$1'); }); // «graciaaas», «okk»
    var i = 0;
    while (i < palabras.length) {
      var avance = 0;
      for (var k = 0; k < FRASES_CORTESIA.length && !avance; k++) {
        var f = FRASES_CORTESIA[k];
        if (palabras.slice(i, i + f.length).join(' ') === f.join(' ')) avance = f.length;
      }
      if (!avance) return false;
      i += avance;
    }
    return true;
  }

  /** Resuelta, pospuesta o de un contacto bloqueado: ni verde ni ámbar. */
  function fueraDeLaLista(conv) {
    if (conv && (conv.status === 'resolved' || conv.status === 'snoozed')) return true;
    return !!(conv && conv.meta && conv.meta.sender && conv.meta.sender.blocked === true);
  }

  /**
   * Ámbar: la conversación está ABIERTA (la IA la pasó a una persona, o una
   * persona tomó el control) y lo último que se le dijo al cliente lo dijo la IA (saliente del AgentBot): ninguna
   * asesora le ha respondido todavía. En `pending` la lleva la IA: no es ámbar. Si el cliente escribió después, es
   * verde (sinRespuesta), no ámbar.
   */
  function esperaPersona(conv) {
    if (!conv || conv.status !== 'open' || fueraDeLaLista(conv)) return false;
    var ultimo = ultimoVisible(conv);
    if (!ultimo || Number(ultimo.message_type) !== 1) return false;
    return ultimo.sender_type === 'AgentBot' || !!(ultimo.sender && ultimo.sender.type === 'agent_bot');
  }

  /**
   * Morado («los colores donde el agente responde y nosotros no»): la conversación
   * está en `pending` (la lleva la IA) y lo último que se le dijo al cliente lo dijo la IA. Si el cliente escribió
   * después, es verde; si una asesora respondió, sin color.
   */
  function laLlevaLaIa(conv) {
    if (!conv || conv.status !== 'pending' || fueraDeLaLista(conv)) return false;
    var ultimo = ultimoVisible(conv);
    if (!ultimo || Number(ultimo.message_type) !== 1) return false;
    return ultimo.sender_type === 'AgentBot' || !!(ultimo.sender && ultimo.sender.type === 'agent_bot');
  }

  /** El último mensaje que no es actividad (2) ni nota privada: entrante (0), saliente (1) o plantilla (3). */
  function ultimoVisible(conv) {
    var candidatos = [];
    if (conv && Array.isArray(conv.messages)) candidatos = candidatos.concat(conv.messages);
    if (conv && conv.last_non_activity_message) candidatos.push(conv.last_non_activity_message);
    var ultimo = null;
    for (var i = 0; i < candidatos.length; i++) {
      var m = candidatos[i];
      if (!m || m.private === true) continue;
      var tipo = Number(m.message_type);
      if (tipo !== 0 && tipo !== 1 && tipo !== 3) continue;
      var t = Number(m.created_at) || 0;
      var tu = ultimo ? Number(ultimo.created_at) || 0 : -1;
      if (!ultimo || t > tu || (t === tu && Number(m.id) > Number(ultimo.id))) ultimo = m;
    }
    // (auditoría del panel, ALTA): la lista de Chatwoot 4.17.1 trae solo el último mensaje (`messages`, de
    // cualquier tipo) y el último que no es actividad (`last_non_activity_message`, notas privadas incluidas). Si los dos
    // son privados o actividad (la IA deja su nota en cada traspaso), no se sabe cuál fue el último público: se piden los
    // mensajes de esa conversación (una vez por estado, con tope de peticiones) y mientras tanto la tarjeta va sin color.
    if (!ultimo && conv && conv.id !== undefined) return ultimoPedido(conv);
    return ultimo;
  }

  var ultimosPedidos = {};
  var pidiendo = 0;
  var PIDIENDO_MAX = 2;
  function ultimoPedido(conv) {
    var ref = conv.last_non_activity_message || (Array.isArray(conv.messages) && conv.messages[conv.messages.length - 1]) || {};
    var clave = conv.id + ':' + (ref.id || '');
    var guardado = ultimosPedidos[clave];
    if (guardado) return guardado.estado === 'listo' ? guardado.mensaje : null;
    var cuenta = /^\/app\/accounts\/(\d+)/.exec(window.location.pathname);
    if (!cuenta || pidiendo >= PIDIENDO_MAX) return null;
    ultimosPedidos[clave] = { estado: 'pidiendo', mensaje: null };
    pidiendo++;
    // por la cola de los números (después de que Chatwoot cargue su lista, y no más de dos a la vez con ellos).
    var pedido = new Promise(function (listo, falla) {
      encolar('msj|' + clave, 2, function () {
        return chatwoot('GET', '/api/v1/accounts/' + cuenta[1] + '/conversations/' + conv.id + '/messages').then(function (r) { listo(r); }, function (e) { falla(e); });
      });
    });
    pedido.then(
      function (r) {
        var lista = (r && Array.isArray(r.payload) ? r.payload : []).filter(function (m) {
          var tipo = Number(m && m.message_type);
          return m && m.private !== true && (tipo === 0 || tipo === 1 || tipo === 3);
        });
        lista.sort(function (a, b) { return (Number(a.created_at) - Number(b.created_at)) || (Number(a.id) - Number(b.id)); });
        ultimosPedidos[clave] = { estado: 'listo', mensaje: lista.length ? lista[lista.length - 1] : null };
        pidiendo--;
        raf(pintarLista);
      },
      function () {
        // Sin repetir en bucle: la clave queda «lista» sin mensaje (sin color) hasta que cambie la conversación.
        ultimosPedidos[clave] = { estado: 'listo', mensaje: null };
        pidiendo--;
      }
    );
    return null;
  }

  /**
   * Las tarjetas de la lista y su conversación, sin pedir nada al servidor: el árbol de Vue de la app
   * (`#app._vnode`, que Vue deja siempre en el contenedor) tiene cada tarjeta con su prop `chat`, que
   * es la conversación del store de Chatwoot. Se busca la instancia cuyo elemento es `.conversation`.
   */
  var listaCache = null;
  function tarjetas() {
    var raiz = document.getElementById('app');
    var vraiz = raiz && raiz._vnode;
    if (!vraiz) return null;
    var desde = listaCache && !listaCache.isUnmounted ? listaCache.subTree : vraiz;
    var halladas = [];
    var visitados = 0;
    var pila = [desde];
    while (pila.length && visitados < 60000) {
      var v = pila.pop();
      visitados++;
      if (!v || typeof v !== 'object') continue;
      var inst = v.component;
      if (inst) {
        var el = inst.subTree && inst.subTree.el;
        if (el && el.nodeType === 1) {
          if (el.classList.contains('conversations-list')) listaCache = inst;
          var p = inst.props;
          if (p && p.chat && p.chat.id !== undefined && el.classList.contains('conversation')) {
            halladas.push({ el: el, chat: p.chat, contacto: p.currentContact || null });
            continue;
          }
        }
        pila.push(inst.subTree);
        continue;
      }
      if (v.suspense && v.suspense.activeBranch) pila.push(v.suspense.activeBranch);
      if (Array.isArray(v.children)) {
        for (var i = v.children.length - 1; i >= 0; i--) pila.push(v.children[i]);
      }
    }
    return halladas;
  }

  var avisoSinTarjetas = false;
  function pintarLista() {
    if (!document.querySelector('.conversation')) return;
    var lista = tarjetas();
    if (!lista || lista.length === 0) {
      if (!avisoSinTarjetas) log('no encuentro los datos de las tarjetas de la lista (#app._vnode): no pinto las conversaciones sin respuesta');
      avisoSinTarjetas = true;
      return;
    }
    avisoSinTarjetas = false;
    var marcar = function (el, atributo, valor) {
      var actual = el.getAttribute(atributo);
      if (valor && actual !== valor) el.setAttribute(atributo, valor);
      else if (!valor && actual !== null) el.removeAttribute(atributo);
    };
    // con filtros, la tarjeta que no los cumple (llegó por el websocket, o ya no espera) no se ve; la abierta, sí.
    var cr = document.getElementById(ID_FILTROS) ? criterio() : null;
    lista.forEach(function (t) {
      marcar(t.el, ATR_FUERA, cr && !t.el.classList.contains('active') && !cr.cumple(t.chat) ? '1' : null);
      asegurarResolver(t.el, t.chat);
      // Auditoría del panel (baja): al bloquear, Chatwoot actualiza el contacto de la tarjeta, no `chat.meta.sender`.
      if (t.contacto && t.contacto.blocked === true) {
        marcar(t.el, MARCA_SIN_RESPUESTA, null);
        marcar(t.el, MARCA_ESPERA_PERSONA, null);
        marcar(t.el, MARCA_LLEVA_IA, null);
        return;
      }
      var verde = sinRespuesta(t.chat) === true;
      var ambar = !verde && esperaPersona(t.chat);
      marcar(t.el, MARCA_SIN_RESPUESTA, verde ? '1' : null);
      marcar(t.el, MARCA_ESPERA_PERSONA, ambar ? '1' : null);
      marcar(t.el, MARCA_LLEVA_IA, !verde && !ambar && laLlevaLaIa(t.chat) ? '1' : null);
    });
  }

  // ───────────────────────────── 7. «✓ Resolver» en cada tarjeta abierta ─────────────────────────────

  /**
   * (Andrés, Marketing: «necesitamos acá un botón de marcar como resuelto… así ya sabemos que los verdes de
   * verdad son personas que están esperando un manejo»). Un botón pequeño ✓ en cada tarjeta de la lista nativa, SOLO de
   * conversaciones `open` (ni pending, que la lleva la IA, ni resolved). Se ve al pasar el ratón (y siempre en pantallas
   * táctiles). Al pulsarlo: POST …/conversations/:id/toggle_status {status: 'resolved'} con la sesión de quien pulsa, sin
   * abrir la conversación, y un aviso «Resuelta · Deshacer» de unos 5 s; «Deshacer» la reabre (status open). Ojo:
   * reabrir con toggle_status la asigna a quien pulsa si es agent (handle_human_open de ConversationsController, v4.17.1).
   * La lista es virtual (Virtualizer recicla tarjetas): al pulsar, la conversación se lee del árbol de Vue EN ESE MOMENTO.
   */
  var ATR_RESOLVER = 'data-negocio-resolver';
  var ID_AVISO_BREVE = 'negocio-aviso-breve';
  var resolviendo = {};

  function asegurarResolver(el, chat) {
    var boton = null;
    for (var i = 0; i < el.children.length; i++) {
      if (el.children[i].hasAttribute(ATR_RESOLVER)) boton = el.children[i];
    }
    if (!chat || chat.status !== 'open') {
      if (boton) boton.remove();
      return;
    }
    if (boton) return;
    boton = document.createElement('button');
    boton.type = 'button';
    boton.setAttribute(ATR_RESOLVER, '');
    boton.title = 'Marcar como resuelta';
    boton.setAttribute('aria-label', 'Marcar como resuelta');
    boton.textContent = '✓';
    boton.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation(); // que no abra la conversación (el @click de ConversationCard.vue está en la tarjeta)
      resolverTarjeta(el, boton);
    });
    el.appendChild(boton);
  }

  function resolverTarjeta(el, boton) {
    var t = (tarjetas() || []).filter(function (x) { return x.el === el; })[0];
    var cuenta = cuentaDeLaRuta();
    if (!t || !cuenta || t.chat.id === undefined) {
      avisoBreve('No pudimos marcarla como resuelta. Recarga la página y vuelve a intentarlo.');
      return;
    }
    if (t.chat.status !== 'open') return;
    var id = String(t.chat.id);
    if (resolviendo[id]) return;
    resolviendo[id] = true;
    boton.disabled = true;
    var ruta = '/api/v1/accounts/' + cuenta + '/conversations/' + encodeURIComponent(id) + '/toggle_status';
    chatwoot('POST', ruta, { status: 'resolved' })
      .then(
        function () {
          avisoBreve('Resuelta', 'Deshacer', function () {
            chatwoot('POST', ruta, { status: 'open' }).then(
              function () { avisoBreve('Abierta otra vez'); },
              function (err) {
                log('no se pudo deshacer la resolución de la conversación ' + id + ': ' + err.message);
                avisoBreve('No se pudo deshacer: ' + err.message);
              }
            );
          });
        },
        function (err) {
          log('no se pudo marcar como resuelta la conversación ' + id + ': ' + err.message);
          avisoBreve('No se pudo marcar como resuelta: ' + err.message);
        }
      )
      .then(function () {
        delete resolviendo[id];
        boton.disabled = false;
      });
  }

  /** Un aviso breve abajo a la izquierda (unos 5 s), con una acción opcional («Deshacer»). Sin datos del cliente. */
  var relojAvisoBreve = null;
  function avisoBreve(texto, accion, alPulsar) {
    var viejo = document.getElementById(ID_AVISO_BREVE);
    if (viejo) viejo.remove();
    if (relojAvisoBreve) clearTimeout(relojAvisoBreve);
    var a = document.createElement('div');
    a.id = ID_AVISO_BREVE;
    a.setAttribute('role', 'status');
    var t = document.createElement('span');
    t.textContent = texto;
    a.appendChild(t);
    if (accion && alPulsar) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = accion;
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        a.remove();
        alPulsar();
      });
      a.appendChild(document.createTextNode(' · '));
      a.appendChild(b);
    }
    document.body.appendChild(a);
    relojAvisoBreve = setTimeout(function () { a.remove(); }, accion ? 5000 : 4000);
  }

  // ───────────────────────────── 8. Asignar a quien abre ─────────────────────────────

  /**
   * (Andrés, Marketing: «lo importante es, apenas ella entra a esa conversación, se le asigna a ella»).
   * Cuando una persona con rol `agent` en la cuenta (nunca un administrador) abre una conversación `open` (nunca
   * pending: la lleva la IA) SIN asesora (sin asignada, o asignada solo al Agent Bot), se le asigna:
   * POST …/conversations/:id/assignments {assignee_id: <su id de /api/v1/profile>} (Conversations::AssignmentService).
   * Una sola vez por conversación y por carga de la página; si falla, un aviso discreto. El estado se lee de Chatwoot
   * al abrir (GET …/conversations/:id), no de la lista.
   * PENDIENTE (no se hace, decisión): reasignar las de una asesora desconectada; riesgo de quitarle trabajo a
   * una compañera.
   */
  var asignacion = { vistas: {}, tomando: false };

  /**
   * Pide al CRM que asigne la conversación a quien mira (`modo`: «abrir» o «tomar»). El CRM vuelve a leerla en Chatwoot
   * dentro de una fila por conversación: si otra persona la tomó antes, contesta `ocupada` con su nombre y no la toca.
   * Sin CRM (ruta que no existe o no contesta), `null`: quien llama hace lo de antes.
   */
  function tomarEnCrm(c, modo) {
    if (!API_TOMAR) return Promise.resolve(null);
    return crm('POST', API_TOMAR, { conversacion: Number(c.id), modo: modo }).then(
      function (r) { return r && typeof r.estado === 'string' ? r : null; },
      function (err) {
        log('el CRM no pudo tomar la conversación ' + c.id + ': ' + (err && err.message));
        return null;
      }
    );
  }

  function asegurarAsignacion() {
    var c = conversacionActual();
    if (!c || asignacion.vistas[c.clave]) return;
    asignacion.vistas[c.clave] = true;
    // Solo una asesora (rol agent), solo una abierta (nunca la de la IA) y solo si nadie la tiene. Lo comprueba primero
    // aquí (lo normal: no hay nada que hacer) y, para asignar, el CRM otra vez en su fila (dos a la vez: gana la primera).
    leerPerfil()
      .then(function (p) {
        var enCuenta = ((p && p.accounts) || []).filter(function (x) { return String(x.id) === c.cuenta; })[0];
        var rol = enCuenta ? enCuenta.role : p && p.role;
        if (rol !== 'agent' || !p.id) return null;
        return chatwoot('GET', rutaDe(c)).then(function (conv) {
          var meta = (conv && conv.meta) || {};
          var tieneAsesora = !!meta.assignee && meta.assignee_type !== 'AgentBot';
          if (!conv || conv.status !== 'open' || tieneAsesora) return null;
          return tomarEnCrm(c, 'abrir').then(function (r) {
            if (r) return null;
            // Sin CRM, lo de antes: con la sesión de quien abre.
            return chatwoot('POST', rutaDe(c) + '/assignments', { assignee_id: p.id }).then(null, function (err) {
              log('no se pudo asignar la conversación ' + c.id + ': ' + err.message);
              avisoBreve('No se pudo asignarte esta conversación: ' + err.message);
            });
          });
        });
      })
      .then(null, function (err) {
        log('no se pudo comprobar si asignar la conversación ' + c.id + ': ' + (err && err.message));
      });
  }

  /**
   * «Tomar el control» (el aviso de Chatwoot «Esta conversación está siendo gestionada por…», ReplyBoxBanner.vue de
   * v4.17.1): el clic no llega a Chatwoot; lo hace el CRM (`tomarEnCrm`, modo «tomar»), que asigna a quien pulsa (asesora o
   * administrador), la deja abierta y nunca se la quita a otra persona. Si otra la tomó antes: «Este chat ya lo tiene …».
   * Sin CRM, lo mismo que hace Chatwoot, pero leyendo antes la conversación: si ya tiene asesora, no se toca.
   */
  var TEXTO_TOMAR = /^(?:tomar el control|take over)$/i;
  function botonTomarElControl(objetivo) {
    var b = objetivo && objetivo.closest ? objetivo.closest('.woot-banner button') : null;
    return b && TEXTO_TOMAR.test((b.textContent || '').trim()) ? b : null;
  }
  function alTomarElControl(ev) {
    if (!botonTomarElControl(ev.target)) return;
    var c = conversacionActual();
    if (!c || !sesion()) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (asignacion.tomando) return;
    asignacion.tomando = true;
    tomarEnCrm(c, 'tomar')
      .then(function (r) { return r || tomarSinCrm(c); })
      .then(
        function (r) {
          asignacion.tomando = false;
          asignacion.vistas[c.clave] = true;
          if (r.estado === 'ocupada') avisoBreve('Este chat ya lo tiene ' + (r.quien || 'otra persona del equipo') + '.');
          else avisoBreve('Listo: este chat es tuyo.');
        },
        function (err) {
          asignacion.tomando = false;
          avisoBreve('No se pudo tomar este chat: ' + (err && err.message));
        }
      );
  }
  /** Sin CRM: leer, y solo si nadie la tiene, abrir y asignar con la sesión de quien pulsa. */
  function tomarSinCrm(c) {
    return Promise.all([leerPerfil(), chatwoot('GET', rutaDe(c))]).then(function (x) {
      var p = x[0];
      var meta = (x[1] && x[1].meta) || {};
      var otra = meta.assignee && meta.assignee_type !== 'AgentBot' && meta.assignee.id !== p.id ? meta.assignee : null;
      if (otra) return { estado: 'ocupada', quien: otra.available_name || otra.name };
      var abrir = x[1] && x[1].status !== 'open' ? chatwoot('POST', rutaDe(c) + '/toggle_status', { status: 'open' }) : Promise.resolve();
      return abrir
        .then(function () { return chatwoot('POST', rutaDe(c) + '/assignments', { assignee_id: p.id }); })
        .then(function () { return { estado: 'tomada' }; });
    });
  }

  /**
   * La leyenda de los tres colores («coloca las convenciones entre la palabra conversaciones y los items…») ya
   * no se pinta: el mismo día el equipo pidió quitarla («quita esta convención, quedó muy bien») porque las pestañas de
   * colores la sustituyen. Solo se quita la que hubiera dejado una versión anterior del script.
   */
  function asegurarLeyenda() {
    var existente = document.getElementById(ID_LEYENDA);
    if (existente) existente.remove();
  }

  // ───────────────────────────── 6. Pestañas «Pendiente asignación inicial», «La lleva la IA» y «Todos» ─────────────────────────────

  /**
   * («mejor: mías, espera a una asesora, la lleva la IA, Todos»; Marketing: los colores
   * gustan pero «no son muy visibles», quieren el número real de lo que necesita atención, cada una de su color). En
   * v4.17.1 la fila es ChatTypeTabs.vue → Tabs.vue + TabsItem.vue: `div.h-10.px-3 > ul > li > a > [nombre, div > span]`,
   * con los <li> en el orden de ASSIGNEE_TYPE_TAB_PERMISSIONS (me, unassigned, all; los tres para agent y administrator).
   * Mías es la nativa; «Sin asignar» y la «Todos» nativa se ocultan (siguen en el DOM). Las tres nuestras van al FINAL
   * del <ul> (fuera del fragmento del v-for de Vue, que así no las mueve) y el orden visual lo pone `order`. Si la fila
   * no tiene esa forma, no se toca nada y se dice una vez en console.debug.
   *
   * tarde (responsable, con capturas: «debería mostrar normal, no ser otra bandeja con menos datos; en la
   * sección Mías está perfecto»): NO hay lista propia. Cada pestaña nuestra deja la LISTA NATIVA con su filtro:
   *  - la «Todos» nativa (assignee all): clic programático en su <a> (TabsItem → ChatTypeTabs → updateAssigneeTab);
   *  - el estado: lo que hace el desplegable (ConversationBasicFilter.vue#handleStatusChange): `basicFilterChange` de
   *    ChatListHeader.vue (→ ChatList.vue#onBasicFilterChange, que cambia su `activeStatus` y vuelve a pedir la lista)
   *    y `setChatStatusFilter` en el store (la etiqueta del desplegable). Por el VALOR (open, pending, all), no por el
   *    texto traducido; y sin guardar los uiSettings de la persona (el desplegable sí los guarda): al recargar, la
   *    lista vuelve a lo que la persona tenía;
   *  - «Pendiente asignación inicial»: además la ruta nativa `…/unattended/conversations` con el $router de la app.
   * Se comprueba en cada pasada (como mucho INTENTOS_MAX veces por filtro). Al tocar Mías (o si Alt+N cambia la
   * pestaña nativa): Mías, «Abiertas» y, si se estaba en unattended, la ruta de antes. Ir a otra lista del menú también
   * suelta la pestaña propia (y deja «Abiertas»).
   *
   * El número es `meta.all_count` de GET …/conversations/meta con la sesión de quien está conectado
   * (PermissionFilterService: cada persona cuenta lo de sus bandejas). Se pide al poner las pestañas, cada 30 s y al
   * cambiar de ruta.
   *
   * con una LÍNEA ELEGIDA (la ruta nativa `…/inbox/:inbox_id`; la vista general, una etiqueta o un
   * equipo no son una línea):
   *  - «Pendiente asignación inicial» es la de esa línea. Chatwoot 4.17.1 no tiene ruta de no atendidas por bandeja
   *    (conversation.routes.js: `unattended/conversations` no lleva `inbox_id`), así que NO se va a unattended: se queda
   *    la lista nativa de la línea (assignee all + «Abiertas») y a SU petición (GET …/conversations, en
   *    XMLHttpRequest.open, como la fecha en la sección 9) se le añade `conversation_type=unattended`, que
   *    ConversationFinder aplica junto con `inbox_id`. Exacta al cargar; si una tarjeta deja de estar sin atender
   *    mientras se mira (la asesora responde), sigue a la vista hasta la próxima carga (como en «Todos»). El número,
   *    del meta con `inbox_id`. Si la lista que se ve no lleva el filtro que toca (`cuadrarListaEspera`), se pide otra vez.
   *  - Si el CRM dice que la línea no tiene IA (`bandejasIa`), «La lleva la IA» no está y la fila de filtros dice
   *    «Línea atendida solo por asesoras». En la vista general, las cuatro pestañas como siempre.
   */
  /** Un número por pestaña propia, sin leer (null). */
  var pestanas = {
    activa: null, base: null, ruta: null, rutaNueva: true, rutaAntes: null, navegando: null, navegandoHasta: 0, saliendo: false,
    intentos: { asignada: 0, estado: 0, visto: false }, logrado: false, restaurar: null, avisoFiltro: false,
    saltando: false, avisoForma: false, avisoNumeros: false,
  };

  function cuentaDeLaRuta() {
    var m = /^\/app\/accounts\/(\d+)/.exec(window.location.pathname);
    return m ? m[1] : null;
  }

  /** La lista en la que se está, sin la conversación abierta: /dashboard y /conversations/:id son «Todas». */
  function listaDeRuta(ruta) {
    return String(ruta || '').replace(/\/(?:conversations|inbox-view\/conversation)\/\d+.*$/, '').replace(/\/(?:dashboard|conversations)\/?$/, '');
  }

  function enEspera(ruta) {
    return /^\/app\/accounts\/\d+\/unattended\/conversations(?:\/|$)/.test(String(ruta || ''));
  }

  /** la línea elegida (la ruta nativa …/inbox/:inbox_id, con o sin conversación abierta); null si no hay. */
  function lineaDeRuta(ruta) {
    var m = /^\/app\/accounts\/\d+\/inbox\/(\d+)(?:\/|$)/.exec(String(ruta || ''));
    return m ? m[1] : null;
  }

  /** hay una línea elegida y el CRM dice que no tiene IA. */
  function lineaSinIa() {
    var l = lineaDeRuta(window.location.pathname);
    return l !== null && !tieneIa(l);
  }

  /** «Pendiente asignación inicial» por la ruta unattended solo sin línea elegida (con línea, se queda en ella). */
  function usaRutaEspera(clave) {
    return PESTANAS[clave].ruta === 'unattended' && lineaDeRuta(window.location.pathname) === null;
  }

  /** «Pendiente asignación inicial» activa en la lista de una línea (la petición lleva conversation_type). */
  function esperaEnLinea() {
    var ruta = window.location.pathname;
    return pestanas.activa === 'espera' && lineaDeRuta(ruta) !== null && listaDeRuta(ruta) === pestanas.base;
  }
  function ponerTexto(el, texto) {
    // Solo si cambia: escribir el mismo texto también es una mutación y despertaría al observador.
    if (el && el.textContent !== texto) el.textContent = texto;
  }

  function ponerAtributo(el, nombre, valor) {
    if (!el) return;
    if (valor === null) { if (el.hasAttribute(nombre)) el.removeAttribute(nombre); }
    else if (el.getAttribute(nombre) !== valor) el.setAttribute(nombre, valor);
  }

  function clasesCon(className, quitar, poner) {
    return String(className || '').split(/\s+/).filter(function (c) { return c && quitar.indexOf(c) < 0; }).concat(poner).join(' ');
  }

  /** La fila de pestañas y sus tres <li> nativos; `forma: false` si está pero no tiene la forma de v4.17.1. */
  function sitioPestanas() {
    var envoltura = document.querySelector('.conversations-list-wrap');
    if (!envoltura) return null;
    var caja = null;
    for (var i = 0; i < envoltura.children.length; i++) {
      var h = envoltura.children[i];
      if (h.id !== ID_LEYENDA && h.classList.contains('h-10') && h.classList.contains('px-3')) { caja = h; break; }
    }
    if (!caja) return null;
    var ul = caja.querySelector('ul');
    var nativas = [];
    if (ul) {
      for (var k = 0; k < ul.children.length; k++) {
        var li = ul.children[k];
        if (li.tagName === 'LI' && !li.hasAttribute('data-negocio-propia')) nativas.push(li);
      }
    }
    var forma = nativas.length === NATIVAS.length && nativas.every(function (x) {
      var a = x.firstElementChild;
      return !!a && a.tagName === 'A';
    });
    return { envoltura: envoltura, caja: caja, ul: ul, nativas: nativas, forma: forma };
  }

  /** Una pestaña nuestra con la forma de la nativa de modelo (sus clases, sin las de estado) y su color. */
  function crearPestana(clave, modelo) {
    var def = PESTANAS[clave];
    var aModelo = modelo.firstElementChild;
    var chapaModelo = aModelo.querySelector('div');
    var li = document.createElement('li');
    li.id = def.id;
    li.className = modelo.className;
    li.setAttribute('data-negocio-propia', clave);
    var a = document.createElement('a');
    a.className = clasesCon(aModelo.className, CLASES_A_ESTADO, CLASES_A_INACTIVA);
    a.setAttribute('role', 'button');
    a.setAttribute('tabindex', '0');
    a.setAttribute('aria-pressed', 'false');
    a.title = def.titulo;
    var punto = document.createElement('i');
    punto.setAttribute('data-punto', '');
    punto.setAttribute('aria-hidden', 'true');
    punto.style.backgroundColor = def.color;
    var nombre = document.createElement('span');
    nombre.setAttribute('data-nombre', '');
    nombre.textContent = def.nombre;
    var chapa = document.createElement('div');
    chapa.className = clasesCon(chapaModelo ? chapaModelo.className : '', CLASES_CHAPA_ESTADO, CLASES_CHAPA_INACTIVA);
    chapa.setAttribute('data-chapa', '');
    var numero = document.createElement('span');
    numero.textContent = '…';
    chapa.appendChild(numero);
    if (def.color) a.appendChild(punto); // «Todos», sin color propio: neutra como Mías
    a.appendChild(nombre);
    a.appendChild(chapa);
    li.appendChild(a);
    a.addEventListener('click', function (ev) {
      ev.preventDefault();
      if (!bloqueoDe(clave)) activarPestana(clave);
    });
    a.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      if (!bloqueoDe(clave)) activarPestana(clave);
    });
    return li;
  }

  /** El número y el estado activo de las dos nuestras (sin escribir lo que no cambia). */
  function pintarPestanas() {
    Object.keys(PESTANAS).forEach(function (clave) {
      var def = PESTANAS[clave];
      var li = document.getElementById(def.id);
      if (!li) return;
      var a = li.firstElementChild;
      var activa = pestanas.activa === clave;
      ponerAtributo(li, 'data-oculta', clave === 'ia' && lineaSinIa() ? '1' : null); //
      ponerAtributo(li, 'data-activa', activa ? '1' : '0');
      ponerAtributo(a, 'aria-pressed', activa ? 'true' : 'false');
      var r = numeroPestana(clave); // : de la caché corta (null: aún no; 'nd': con esos filtros no se calcula)
      var n = r && r !== 'nd' ? r.n : null;
      var bloqueo = bloqueoDe(clave); // req. 14: lo que no se puede filtrar de forma exacta, desactivado y explicado
      ponerAtributo(li, 'data-desactivada', bloqueo ? '1' : null);
      ponerAtributo(a, 'aria-disabled', bloqueo ? 'true' : null);
      var chapa = li.querySelector('[data-chapa]');
      ponerAtributo(chapa, 'data-hay', !bloqueo && typeof n === 'number' && n > 0 ? '1' : '0');
      ponerAtributo(chapa, 'data-sin-numero', def.chapa === false ? '1' : null); // : sin cifra a la vista
      var masP = r && r !== 'nd' && r.mas && typeof n === 'number' && n >= 0;
      ponerTexto(chapa.firstElementChild, bloqueo || r === 'nd' ? '—' : n === null ? '…' : n < 0 ? '?' : String(n) + (masP ? '+' : ''));
      var total = def.chapa === false && typeof n === 'number' && n >= 0 ? ' En total: ' + n.toLocaleString('es-CO') + '.' : '';
      ponerAtributo(a, 'title', bloqueo || def.titulo + total + (n !== null && n < 0 ? ' (No se pudo leer el número.)' : ''));
      ponerAtributo(a, 'aria-label', def.nombre + (!bloqueo && typeof n === 'number' && n >= 0 ? ': ' + n : ''));
    });
    pintarChapaMias();
  }

  /** Con filtros, la chapa de Mías es la nuestra (la nativa cuenta sin ellos y se tapa con CSS). */
  function pintarChapaMias() {
    var li = document.querySelector('li[' + ATR_NATIVA + '="me"]');
    var a = li && li.firstElementChild;
    if (!a) return;
    var nuestra = a.querySelector('[data-negocio-chapa-mias]');
    if (!hayFiltroLista()) {
      if (nuestra) nuestra.remove();
      return;
    }
    var modelo = a.querySelector('div:not([data-negocio-chapa-mias])');
    if (!nuestra) {
      nuestra = document.createElement('div');
      nuestra.setAttribute('data-negocio-chapa-mias', '');
      nuestra.appendChild(document.createElement('span'));
      a.appendChild(nuestra);
    }
    ponerAtributo(nuestra, 'class', modelo ? modelo.className : '');
    var r = numeroPestana('mias');
    var n = r && r !== 'nd' ? r.n : null;
    ponerTexto(nuestra.firstElementChild, r === 'nd' ? '—' : n === null ? '…' : n < 0 ? '?' : String(n) + (r.mas && n >= 0 ? '+' : ''));
  }

  /**
   * en una lista de etiqueta, bandeja o equipo (conversation.routes.js de v4.17.1:
   * `accounts/:accountId/label/:label`, `…/inbox/:inbox_id`, `…/team/:teamId`), la lista nativa de «La lleva la IA» y
   * de «Todos» lleva ese filtro (ChatList.vue → labels, inbox_id, team_id en api/inbox/conversation.js#meta); el número
   * también, para que coincida con lo que se ve. «Pendiente asignación inicial» va a unattended, sin filtro, salvo con una
   * línea elegida: entonces cuenta la de esa línea (`inbox_id`). Estando en unattended, cuenta la lista a la que
   * se volverá (rutaAntes).
   */
  function filtroDeRuta(clave) {
    if (PESTANAS[clave] && PESTANAS[clave].ruta === 'unattended') {
      var linea = lineaDeRuta(window.location.pathname);
      return linea ? '&inbox_id=' + linea : '';
    }
    var ruta = window.location.pathname;
    if (enEspera(ruta)) ruta = pestanas.rutaAntes || '';
    var m = /^\/app\/accounts\/\d+\/(label|inbox|team)\/([^/]+)/.exec(ruta);
    if (!m) return '';
    var valor;
    try { valor = decodeURIComponent(m[2]); } catch (e) { return ''; }
    if (m[1] === 'label') return '&labels[]=' + encodeURIComponent(valor);
    if (!/^\d+$/.test(valor)) return '';
    return (m[1] === 'inbox' ? '&inbox_id=' : '&team_id=') + valor;
  }

  /** La consulta del número de cada pestaña: la misma que su lista (estado, tipo y etiqueta). */
  function consultaNumero(clave) {
    var q;
    if (clave === 'mias') {
      var estado = pestanas.activa ? 'open' : estadoDeLaLista() || 'open';
      q = 'status=' + encodeURIComponent(estado) + '&assignee_type=me';
    } else {
      q = PESTANAS[clave].consulta;
    }
    return q + filtroDeRuta(clave);
  }

  // ──: los números, en segundo plano, con caché corta y sin pelear con la lista de Chatwoot ──

  /**
   * Medido en un modelo de Chatwoot con 5 hilos (el RAILS_MAX_THREADS de producción) sobre el script anterior: al
   * entrar se pedían 19 cosas a Chatwoot, al abrir la bandeja 29 (los números se pedían otra vez al llegar la respuesta,
   * porque la ruta había cambiado) y al abrir UNA conversación 17 más, aunque la lista no cambiara; y cada 30 s, con la
   * pestaña a la vista, otra tanda (pedirNumeros llamaba a pedirAtajos sin mirar sus 2 minutos). Cada tanda eran unas 13
   * peticiones a la vez (3 de las pestañas, una por atajo, dos filtros avanzados y hasta 4 páginas enteras de «Sin
   * responder»): con 5 hilos, lo que pedía la propia lista de Chatwoot justo después esperaba detrás (la página 2, 1,25 s en
   * vez de 0,7 s). Con varias asesoras, la carga no paraba.
   *
   * Ahora: cada número se guarda con su clave (cuenta, vista, filtros) y vale FRESCO_MS; mientras tanto se pinta el que hay
   * (también el de hace un rato, más tenue). Abrir una conversación de la misma lista no pide nada. Lo que falta va a una
   * cola de COLA_MAX a la vez que arranca cuando Chatwoot terminó de cargar su lista (su `getChatListLoadingStatus` y las
   * peticiones de la lista que se ven pasar por XMLHttpRequest), con un tope de ESPERA_LISTA_MAX_MS. Cada número se pinta
   * en cuanto llega (no se espera a todos). Chatwoot no tiene una llamada que cuente varias etiquetas a la vez: cada
   * número sigue siendo un `…/conversations/meta` (o unas páginas, con fecha o «Sin responder»).
   */
  var FRESCO_MS = 60 * 1000;
  var VIEJO_MS = 15 * 60 * 1000;
  var COLA_MAX = 2;
  var ESPERA_LISTA_MAX_MS = 5000;
  var CLAVE_NUMEROS = 'negocio.bandeja.numeros';
  var numeros = { datos: leerGuardado('sessionStorage', CLAVE_NUMEROS) || {}, enVuelo: {}, guardarReloj: null };
  var cola = { tareas: [], activos: 0, reloj: null, esperandoDesde: 0 };
  /** Las peticiones de la lista nativa en curso (las ve xhrAbrir). */
  var listaNativa = { pidiendo: 0, desde: 0 };

  function leerGuardado(almacen, clave) {
    try {
      var t = window[almacen].getItem(clave);
      return t ? JSON.parse(t) : null;
    } catch (e) {
      return null;
    }
  }
  function guardarEn(almacen, clave, valor) {
    try {
      if (valor === null) window[almacen].removeItem(clave);
      else window[almacen].setItem(clave, JSON.stringify(valor));
    } catch (e) { /* sin almacenamiento: solo en memoria */ }
  }

  function numeroDe(clave) {
    var d = numeros.datos[clave];
    if (!d || typeof d.en !== 'number' || Date.now() - d.en > VIEJO_MS) return null;
    return d;
  }
  function esFresco(clave) {
    var d = numeros.datos[clave];
    return !!d && Date.now() - d.en < FRESCO_MS;
  }
  /** Un fallo no borra el último número bueno (solo aplaza el siguiente intento); sin ninguno, «?». */
  function apuntarNumero(clave, r) {
    var antes = numeros.datos[clave];
    if (!r || typeof r.n !== 'number' || r.n < 0) {
      numeros.datos[clave] = antes && antes.n >= 0 ? { n: antes.n, mas: antes.mas, en: Date.now() } : { n: -1, mas: false, en: Date.now() };
    } else {
      numeros.datos[clave] = { n: r.n, mas: !!r.mas, en: Date.now() };
    }
    // Se guarda en el acto (son pocos y cortos): al recargar se pintan sin esperar. Los de hace más de VIEJO_MS se tiran.
    var ahora = Date.now();
    var quedan = {};
    Object.keys(numeros.datos).forEach(function (k) { if (ahora - numeros.datos[k].en < VIEJO_MS) quedan[k] = numeros.datos[k]; });
    numeros.datos = quedan;
    guardarEn('sessionStorage', CLAVE_NUMEROS, quedan);
  }

  /** Chatwoot está cargando su lista (su propio indicador o una petición de la lista en curso). */
  function chatwootCargando() {
    var st = storeDeLaApp();
    var cargando = false;
    try { cargando = !!(st && st.getters && st.getters.getChatListLoadingStatus === true); } catch (e) { cargando = false; }
    return cargando || (listaNativa.pidiendo > 0 && Date.now() - listaNativa.desde < 8000);
  }

  /** Pone un trabajo (que devuelve una promesa de {n, mas}) en la cola, una sola vez por clave. */
  function encolar(clave, prioridad, trabajo) {
    if (numeros.enVuelo[clave]) return;
    numeros.enVuelo[clave] = true;
    cola.tareas.push({ clave: clave, prioridad: prioridad, trabajo: trabajo, orden: cola.tareas.length, vista: listaDeRuta(window.location.pathname) });
    girarCola();
  }

  /**
   * F5 (lentitud al cambiar de bandeja): lo que se encoló para otra lista (la asesora ya se fue a otra bandeja
   * o vista) no se pide: ocuparía al servidor justo cuando carga la lista nueva. Se vuelve a pedir si regresa.
   */
  function soltarAjenas() {
    var vista = listaDeRuta(window.location.pathname);
    cola.tareas = cola.tareas.filter(function (t) {
      if (t.vista === vista) return true;
      delete numeros.enVuelo[t.clave];
      return false;
    });
  }

  function girarCola() {
    if (detenido) return;
    soltarAjenas();
    while (cola.activos < COLA_MAX && cola.tareas.length) {
      if (chatwootCargando()) {
        if (!cola.esperandoDesde) cola.esperandoDesde = Date.now();
        if (Date.now() - cola.esperandoDesde < ESPERA_LISTA_MAX_MS) {
          if (!cola.reloj) cola.reloj = setTimeout(function () { cola.reloj = null; girarCola(); }, 250);
          return;
        }
      }
      cola.esperandoDesde = 0;
      cola.tareas.sort(function (a, b) { return a.prioridad - b.prioridad || a.orden - b.orden; });
      var t = cola.tareas.shift();
      cola.activos++;
      ejecutar(t);
    }
  }

  function ejecutar(t) {
    var terminar = function (r) {
      cola.activos--;
      delete numeros.enVuelo[t.clave];
      if (detenido) return;
      if (t.clave.indexOf('msj|') !== 0 && t.clave.indexOf('lote|') !== 0) apuntarNumero(t.clave, r);
      pintarNumeros();
      girarCola();
    };
    var p;
    try { p = t.trabajo(); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(terminar, function (e) {
      if (!pestanas.avisoNumeros) log('no se pudo leer un número de la bandeja: ' + (e && e.message ? e.message : 'error'));
      pestanas.avisoNumeros = true;
      terminar(null);
    });
  }

  function pintarNumeros() {
    pintarPestanas();
    pintarAtajos();
  }

  /** Lo que vale un número de Chatwoot (`meta.<campo>`); -1 si no viene. */
  function numeroMeta(j, campo) {
    var n = Number(j && j.meta && j.meta[campo]);
    return isFinite(n) && n >= 0 ? Math.floor(n) : -1;
  }

  /** `labels[]` legible en la URL (Rails lo entiende igual que `labels%5B%5D`). */
  function textoConsulta(params) {
    return params.toString().replace(/labels%5B%5D=/g, 'labels[]=');
  }

  /**
   * Cuántas de la consulta `q` cumplen, por páginas de 25 en el orden `orden`: se para en la primera que no cumple
   * `contiguo` (la lista va en ese orden) y cuenta las que cumplen `cumpleFn`. Como mucho PAGINAS_CONTAR páginas: más
   * allá, `mas` (se pinta «100+»).
   */
  function contarPaginas(base, q, orden, contiguo, cumpleFn) {
    var total = 0;
    var pagina = function (p) {
      return chatwoot('GET', base + '?' + q + '&sort_by=' + orden + '&page=' + p).then(function (j) {
        var lista = j && j.data && Array.isArray(j.data.payload) ? j.data.payload : null;
        if (!lista) throw new Error('lista sin payload');
        for (var i = 0; i < lista.length; i++) {
          if (contiguo && !contiguo(lista[i])) return { n: total, mas: false };
          if (cumpleFn(lista[i])) total += 1;
        }
        if (lista.length < 25) return { n: total, mas: false };
        if (p >= PAGINAS_CONTAR) return { n: total, mas: true };
        return pagina(p + 1);
      });
    };
    return pagina(1);
  }

  /** La clave de la fecha elegida (con el día, para que «Hoy» no valga mañana). */
  function claveFecha() {
    if (!filtros.fecha) return '';
    var d = new Date();
    return filtros.fecha + ':' + d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  }

  /**
   * La consulta del número de una pestaña con los filtros puestos, o 'nd' si con ellos no se puede contar con una llamada
   * (con «Sin responder», «Pendientes de gestión» o una lista que excluye etiquetas, el número está en cada botón).
   */
  function consultaPestanaConFiltros(clave) {
    var q = consultaNumero(clave);
    var cr = criterio();
    if (!cr) return q;
    if (!cr.soloEtiquetas) return 'nd';
    var p = new URLSearchParams(q);
    var ya = p.getAll('labels[]');
    cr.etiquetas.forEach(function (l) { if (ya.indexOf(l) < 0) p.append('labels[]', l); });
    return textoConsulta(p);
  }

  function clavePestana(clave) {
    var q = consultaPestanaConFiltros(clave);
    return q === 'nd' ? 'nd' : 'p|' + cuentaDeLaRuta() + '|' + clave + '|' + q + '|' + claveFecha();
  }

  /** El número de una pestaña: {n, mas, viejo} de la caché, null si aún no hay, 'nd' si con los filtros no se calcula. */
  function numeroPestana(clave) {
    var k = clavePestana(clave);
    if (k === 'nd') return 'nd';
    var d = numeroDe(k);
    return d ? { n: d.n, mas: d.mas, viejo: !esFresco(k) } : null;
  }

  /** Las pestañas que se cuentan: las propias y, con filtros, Mías (su chapa nativa no los tiene en cuenta). */
  function pestanasQueSeCuentan() {
    return Object.keys(PESTANAS).concat(hayFiltroLista() ? ['mias'] : []);
  }

  /**
   * Pone en la cola los números que faltan o ya no están frescos (pestañas y atajos de la vista activa). Es barato: se
   * llama en cada vuelta de `asegurar`, al cambiar de vista o de filtros y con el reloj de 30 s.
   */
  function programarNumeros() {
    var cuenta = cuentaDeLaRuta();
    if (!cuenta || !sesion() || detenido || !document.getElementById(PESTANAS.espera.id)) return;
    var base = '/api/v1/accounts/' + cuenta + '/conversations';
    var corte = filtros.fecha ? corteFecha() : null;
    pestanasQueSeCuentan().forEach(function (clave) {
      var k = clavePestana(clave);
      if (k === 'nd' || esFresco(k)) return;
      var q = consultaPestanaConFiltros(clave);
      var campo = clave === 'mias' ? 'mine_count' : 'all_count';
      // Los totales de «La lleva la IA» y «Todos» no están a la vista: al final de la cola.
      var prioridad = PESTANAS[clave] && PESTANAS[clave].chapa === false ? 3 : 1;
      encolar(k, prioridad, function () {
        // con fecha, por páginas ordenadas por última actividad (nunca `updated_within`). Sin fecha, meta.
        if (corte !== null) return contarPaginas(base, q, 'last_activity_at_desc', function (c) { return Number(c && c.last_activity_at) >= corte; }, function () { return true; });
        return chatwoot('GET', base + '/meta?' + q).then(function (j) { return { n: numeroMeta(j, campo), mas: false }; });
      });
    });
    programarAtajos();
  }

  function routerDeLaApp() {
    try {
      var app = document.querySelector('#app');
      var props = app && app.__vue_app__ && app.__vue_app__.config && app.__vue_app__.config.globalProperties;
      var r = props && props.$router;
      return r && typeof r.push === 'function' ? r : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * ChatListHeader.vue en el árbol de Vue (`#app._vnode`, como `tarjetas()`): la instancia con la prop `activeStatus`
   * (el `activeStatus` de ChatList.vue) y el manejador `onBasicFilterChange` que le pasa ChatList. Se guarda mientras
   * siga montada.
   */
  var cabeceraCache = null;
  function cabeceraDeLaLista() {
    if (cabeceraCache && !cabeceraCache.isUnmounted) return cabeceraCache;
    cabeceraCache = null;
    var raiz = document.getElementById('app');
    var vraiz = raiz && raiz._vnode;
    if (!vraiz) return null;
    var pila = [vraiz];
    var visitados = 0;
    while (pila.length && visitados < 60000) {
      var v = pila.pop();
      visitados++;
      if (!v || typeof v !== 'object') continue;
      var inst = v.component;
      if (inst) {
        var p = inst.props;
        var vp = inst.vnode && inst.vnode.props;
        if (p && typeof p.activeStatus === 'string' && vp && typeof vp.onBasicFilterChange === 'function') {
          cabeceraCache = inst;
          return inst;
        }
        pila.push(inst.subTree);
        continue;
      }
      if (v.suspense && v.suspense.activeBranch) pila.push(v.suspense.activeBranch);
      if (Array.isArray(v.children)) {
        for (var i = v.children.length - 1; i >= 0; i--) pila.push(v.children[i]);
      }
    }
    return null;
  }

  /** El estado de la lista nativa (open, pending, all…), leído de Chatwoot; null si no se encuentra. */
  function estadoDeLaLista() {
    var c = cabeceraDeLaLista();
    return c ? String(c.props.activeStatus || '') : null;
  }

  /**
   * Lo que hace el desplegable de estado (el `basicFilterChange` que llega a ChatList.vue), por el valor y sin guardar
   * uiSettings. NO se toca `setChatStatusFilter` del store: ConversationBasicFilter.vue
   * guarda `status: currentStatusFilter` (el del store) en uiSettings cuando la persona cambia «Ordenar por», y con el
   * store en pending o all Mías arrancaría así al recargar. El store se queda con lo que eligió la persona; la chapa
   * del encabezado sale de `activeStatus` (ChatListHeader.vue), así que enseña el estado que se ve.
   */
  function ponerEstado(valor) {
    var c = cabeceraDeLaLista();
    if (!c) return false;
    if (String(c.props.activeStatus) === valor) return true;
    if (typeof c.emit === 'function') c.emit('basicFilterChange', valor, 'status');
    else c.vnode.props.onBasicFilterChange(valor, 'status');
    return true;
  }

  function rutaDeEspera() {
    var c = conversacionActual();
    return '/app/accounts/' + cuentaDeLaRuta() + '/unattended/conversations' + (c ? '/' + c.id : '');
  }

  /** De unattended a la lista de antes (con la conversación abierta, si la hay). */
  function rutaDeVuelta() {
    var raizCuenta = '/app/accounts/' + cuentaDeLaRuta();
    var antes = pestanas.rutaAntes && !enEspera(pestanas.rutaAntes) ? listaDeRuta(pestanas.rutaAntes) : '';
    var base = antes && antes.indexOf(raizCuenta) === 0 ? antes : raizCuenta;
    var c = conversacionActual();
    if (c) return base + '/conversations/' + c.id;
    return base === raizCuenta ? base + '/dashboard' : base;
  }

  /** Con el $router de la app (sin recargar); si no está, recargando la página en esa ruta. */
  function navegar(ruta) {
    pestanas.navegando = ruta;
    pestanas.navegandoHasta = Date.now() + 4000;
    var r = routerDeLaApp();
    if (!r) {
      window.location.assign(ruta);
      return;
    }
    // Si el router no llega (rechaza, o resuelve con un NavigationFailure de vue-router 4: un Error), no se espera a la
    // ruta: se limpia `navegando` y se suelta la pestaña (queda la nativa tal como esté).
    var fallo = function (e) {
      if (pestanas.navegando !== ruta) return;
      log('no se pudo ir a la lista (' + (e && e.message ? e.message : 'navegación cancelada') + ')');
      pestanas.navegando = null;
      if (pestanas.activa) desactivarPestana(false);
    };
    try {
      var p = r.push(ruta);
      if (p && typeof p.then === 'function') p.then(function (res) { if (res instanceof Error) fallo(res); }, fallo);
    } catch (e) {
      fallo(e);
    }
  }

  function activarPestana(clave) {
    var def = PESTANAS[clave];
    if (!def || detenido) return;
    if (clave === 'ia' && lineaSinIa()) return; // : oculta en una línea sin IA
    var ruta = window.location.pathname;
    if (pestanas.activa !== clave) {
      if (!enEspera(ruta)) pestanas.rutaAntes = ruta; // la lista a la que se vuelve
      pestanas.activa = clave;
      pestanas.logrado = false;
      pestanas.restaurar = null;
      pestanas.saliendo = false;
    }
    // Cada clic en la pestaña (también en la que ya está activa) vuelve a poner su filtro, aunque la persona hubiera
    // elegido otro estado en el desplegable después (ver `visto` en aplicarFiltro).
    pestanas.intentos = { asignada: 0, estado: 0, visto: false };
    pestanas.avisoFiltro = false;
    if (usaRutaEspera(clave) && !enEspera(ruta)) navegar(rutaDeEspera());
    else if (def.ruta !== 'unattended' && enEspera(ruta)) navegar(rutaDeVuelta());
    pestanas.base = listaDeRuta(pestanas.navegando || ruta);
    asegurarPestanas();
    programarNumeros();
  }

  /** Suelta la pestaña propia: «Abiertas» y, si `volver` y se está en unattended, la ruta de antes. Mías la pone Chatwoot. */
  function desactivarPestana(volver) {
    if (!pestanas.activa) return;
    pestanas.activa = null;
    pestanas.base = null;
    pestanas.logrado = false;
    pestanas.restaurar = { intentos: 0 };
    Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_PESTANA + ']'), function (el) { el.removeAttribute(ATR_PESTANA); });
    if (volver && enEspera(window.location.pathname)) {
      pestanas.saliendo = true;
      navegar(rutaDeVuelta());
    }
    restaurarEstado();
    pintarPestanas();
  }

  function restaurarEstado() {
    if (!pestanas.restaurar) return;
    var e = estadoDeLaLista();
    // sin ChatListHeader montado (p. ej. en Informes) no hay nada que deshacer; al volver,
    // ChatList arranca con los uiSettings de la persona y no se pisan.
    if (e === 'open' || e === null) { pestanas.restaurar = null; return; }
    if (pestanas.restaurar.intentos++ >= INTENTOS_MAX) {
      pestanas.restaurar = null;
      log('no pude dejar la lista en «Abiertas»');
      return;
    }
    ponerEstado('open');
  }

  function avisoFiltro(texto) {
    if (pestanas.avisoFiltro) return;
    pestanas.avisoFiltro = true;
    log(texto);
  }

  /**
   * La lista nativa con el filtro de la pestaña propia activa (la ruta va antes). Primero el estado y luego la «Todos»
   * nativa: así las dos peticiones que lanza Chatwoot ya llevan el estado bueno (medido en vivo: al revés, la
   * primera salía con «open» y metía abiertas de más en el store).
   */
  function aplicarFiltro(s) {
    if (pestanas.navegando && Date.now() < pestanas.navegandoHasta) return;
    var def = PESTANAS[pestanas.activa];
    var aTodos = s.nativas[2].firstElementChild;
    var enTodos = aTodos.classList.contains('after:opacity-100');
    // Ya estaba en «Todos» y otra vía (Alt+N) cambió la pestaña nativa: manda la nativa. 
    // con `true`, desde «Pendiente asignación inicial» se sale de unattended (si no, la pestaña se volvía a activar sola).
    if (!enTodos && pestanas.logrado) { desactivarPestana(true); return; }
    var estado = estadoDeLaLista();
    if (estado === null) {
      avisoFiltro('no encuentro ChatListHeader en el árbol de Vue (#app._vnode): no puedo poner el estado «' + def.estado + '»');
    } else if (estado === def.estado) {
      pestanas.intentos.visto = true;
    } else if (pestanas.intentos.visto) {
      // el estado ya fue el de la pestaña y ahora es otro: lo eligió la persona en el
      // desplegable. Se respeta (no se pelea con ella); volver a tocar la pestaña lo pone otra vez.
    } else if (estado !== def.estado) {
      if (pestanas.intentos.estado < INTENTOS_MAX) {
        pestanas.intentos.estado++;
        ponerEstado(def.estado);
        if (estadoDeLaLista() === def.estado) pestanas.intentos.visto = true; // si Chatwoot ya lo refleja
      } else {
        avisoFiltro('no pude poner el estado «' + def.estado + '» en la lista nativa');
      }
    }
    if (!enTodos) {
      if (pestanas.intentos.asignada < INTENTOS_MAX) {
        pestanas.intentos.asignada++;
        aTodos.click(); // alPulsarNativa solo atiende a Mías
      } else {
        avisoFiltro('no pude pasar la lista nativa a «Todos» (assignee all)');
      }
    } else {
      pestanas.logrado = true;
    }
  }

  function asegurarPestanas() {
    if (detenido) return;
    var ruta = window.location.pathname;
    if (ruta !== pestanas.ruta) {
      var antes = pestanas.ruta;
      pestanas.ruta = ruta;
      pestanas.rutaNueva = true;
      // La lista a la que se vuelve desde unattended es la ÚLTIMA en la que se estuvo (medido en vivo: si se
      // quitaba la etiqueta y luego se iba a «Pendiente», al volver reaparecía la etiqueta quitada).
      if (!enEspera(ruta)) pestanas.rutaAntes = ruta;
      var cuentaAntes = antes ? /^\/app\/accounts\/(\d+)/.exec(antes) : null;
      var otraCuenta = !!antes && (cuentaAntes ? cuentaAntes[1] : null) !== cuentaDeLaRuta();
      if (pestanas.navegando && listaDeRuta(ruta) === listaDeRuta(pestanas.navegando)) {
        // Llegó la ruta que pedimos: los filtros se vuelven a comprobar en la lista (quizá nueva).
        pestanas.navegando = null;
        pestanas.intentos = { asignada: 0, estado: 0, visto: false };
        pestanas.logrado = false;
        if (pestanas.activa) pestanas.base = listaDeRuta(ruta);
      } else if (pestanas.activa && (otraCuenta || listaDeRuta(ruta) !== pestanas.base)) {
        if (!otraCuenta && PESTANAS[pestanas.activa].ruta !== 'unattended' && soloCambiaEtiqueta(pestanas.base, listaDeRuta(ruta))) {
          // req. 14: una etiqueta (del menú) no suelta la vista activa.: cambiar de línea (bandeja) tampoco: el estado
          // y la «Todos» nativa siguen puestos en Chatwoot, así que su única petición de la lista ya trae el filtro; antes se
          // soltaba la pestaña (vuelta a «Abiertas» y a Mías) y la lista se pedía 6 o 7 veces.
          pestanas.base = listaDeRuta(ruta);
        } else {
          pestanas.navegando = null;
          desactivarPestana(false); // otra lista del menú u otra cuenta: manda la nativa
        }
      }
      if (pestanas.saliendo && !enEspera(ruta)) pestanas.saliendo = false;
    }
    var s = sitioPestanas();
    if (!s || !s.forma) {
      var barra = document.getElementById(ID_FILTROS);
      if (barra) barra.remove(); // sin pestañas (filtro avanzado o carpeta): tampoco la fila de filtros
      var filaAtajos = document.getElementById(ID_ATAJOS);
      if (filaAtajos) filaAtajos.remove();
      var resumen = document.getElementById(ID_RESUMEN);
      if (resumen) resumen.remove();
      if (s && !s.forma && !pestanas.avisoForma) log('las pestañas de la lista no tienen la forma de v4.17.1 (ul > 3 li > a): no pongo «Pendiente asignación inicial», «La lleva la IA» ni «Todos»');
      if (s && !s.forma) pestanas.avisoForma = true;
      return;
    }
    pestanas.avisoForma = false;
    s.nativas.forEach(function (li, i) { ponerAtributo(li, ATR_NATIVA, NATIVAS[i]); });
    ponerAtributo(s.caja, ATR_PESTANAS, '1');
    Object.keys(PESTANAS).forEach(function (clave) {
      var li = document.getElementById(PESTANAS[clave].id);
      if (!li) li = crearPestana(clave, s.nativas[0]);
      if (li.parentElement !== s.ul) s.ul.appendChild(li); // al final, fuera del fragmento de Vue
    });
    asegurarFiltros(s); // 9. req. 14
    // solo lo que falta o ya no está fresco (abrir una conversación de la misma lista no pide nada).
    pestanas.rutaNueva = false;
    programarNumeros();
    // En unattended sin pestaña propia (p. ej. al recargar): es «Pendiente asignación inicial».
    if (!pestanas.activa && !pestanas.saliendo && enEspera(ruta)) {
      activarPestana('espera');
      return;
    }
    // «La lleva la IA» no existe en una línea sin IA (p. ej. el CRM lo dijo después de activarla).
    if (pestanas.activa === 'ia' && lineaSinIa()) desactivarPestana(false);
    if (pestanas.activa) {
      ponerAtributo(s.envoltura, ATR_PESTANA, pestanas.activa);
      aplicarFiltro(s);
    } else {
      ponerAtributo(s.envoltura, ATR_PESTANA, null);
      if (pestanas.restaurar && !(pestanas.navegando && Date.now() < pestanas.navegandoHasta)) restaurarEstado();
      // Ninguna oculta («Sin asignar», «Todos») puede quedar activa sin pestaña propia (p. ej. Alt+N): a Mías.
      var ocultaActiva = s.nativas.some(function (li, i) {
        return NATIVAS_OCULTAS.indexOf(NATIVAS[i]) >= 0 && li.firstElementChild.classList.contains('after:opacity-100');
      });
      if (ocultaActiva) {
        if (!pestanas.saltando) {
          pestanas.saltando = true;
          s.nativas[0].firstElementChild.click();
        }
      } else {
        pestanas.saltando = false;
      }
    }
    cuadrarListaEspera();
    pintarPestanas();
  }

  /**
   * la lista de la línea lleva `conversation_type=unattended` solo mientras manda «Pendiente asignación inicial».
   * `listaLinea.conEspera` es lo que llevó la ÚLTIMA petición de la lista (lo apunta xhrAbrir). Si no cuadra con lo que toca
   * (al entrar, el cambio de estado o de pestaña nativa ya la vuelve a pedir; al salir a una vista cuyo filtro ya
   * estaba puesto, no), se vuelve a pedir la lista: tras un respiro (la petición de Chatwoot suele llegar antes) y como
   * mucho INTENTOS_MAX veces por cambio, sin bucles si Chatwoot no pide nada por XMLHttpRequest.
   */
  var listaLinea = { conEspera: false, quiere: false, desde: 0, intentos: 0, reloj: null };
  var RESPIRO_LISTA_MS = 900;
  function cuadrarListaEspera() {
    if (detenido) return;
    var quiere = esperaEnLinea();
    if (quiere !== listaLinea.quiere) {
      listaLinea.quiere = quiere;
      listaLinea.desde = Date.now();
      listaLinea.intentos = 0;
    }
    if (listaLinea.conEspera === quiere) return;
    if (pestanas.navegando && Date.now() < pestanas.navegandoHasta) return;
    if (pestanas.activa && !pestanas.logrado) return; // su filtro aún se está poniendo (y eso pide la lista)
    var falta = listaLinea.desde + RESPIRO_LISTA_MS - Date.now();
    if (falta > 0 || listaLinea.intentos >= INTENTOS_MAX) {
      if (falta > 0 && !listaLinea.reloj) listaLinea.reloj = setTimeout(function () { listaLinea.reloj = null; cuadrarListaEspera(); }, falta + 20);
      return;
    }
    listaLinea.intentos++;
    listaLinea.desde = Date.now(); // el siguiente intento, tras otro respiro
    if (!refrescarLista()) log('no encuentro ChatListHeader: la lista de la línea se filtrará en su próxima carga');
    if (!listaLinea.reloj) listaLinea.reloj = setTimeout(function () { listaLinea.reloj = null; cuadrarListaEspera(); }, RESPIRO_LISTA_MS + 20);
  }

  // ───────────────────────────── 9. Filtros dentro de la vista activa (req.) ─────────────────────────────

  /**
   * Requerimiento 14 del negocio: «Los filtros de
   * temporalidad, fecha y etiquetas se acumulan dentro de la vista activa. Agregar una etiqueta no debe devolver la
   * búsqueda a todas las conversaciones ni ocultar las vistas.» Ejemplo central: Mías + «Datos mínimos» + Hoy.
   *
   * DISEÑO (medido en el código de 4.17.1; el resultado tiene que ser EXACTO, no solo de lo cargado):
   *  - Descartado el filtro avanzado nativo (POST …/conversations/filter, FilterService): es exacto y entiende
   *    created_at y last_activity_at, pero ChatList.vue pinta su resultado en lugar de la lista y esconde
   *    ChatTypeTabs (v-if !hasAppliedFiltersOrActiveFolders). Es justo lo que el negocio no quiere.
   *  - Descartado un filtro de cliente sobre las tarjetas cargadas: no es exacto (25 por página y lista virtual).
   * ETIQUETA: ya no es la ruta `label/:label` (una sola). Las elegidas en «Etiqueta…» y en los
   *    atajos van en `labels[]` del GET de la lista (como la fecha, por XMLHttpRequest) y Chatwoot las junta con
   *    «cualquiera» (`tagged_with(labels, any: true)` en ConversationFinder): exacto en el servidor, con la pestaña y el
   *    estado a la vista, también en «Pendiente asignación inicial» (la petición admite `labels[]` con
   *    `conversation_type=unattended`). La etiqueta del menú de Chatwoot (la ruta) sigue funcionando como antes.
   * ATAJOS DE VARIAS CONDICIONES Y «SIN RESPONDER»: como condición sobre cada conversación (`criterio`): lo
   *    que Chatwoot puede filtrar va en la petición (etiquetas, estado, sin asesora, orden) y el resto se recorta en el
   *    navegador; lo que va por tiempo (fecha, minutos de espera) con el orden de la lista, para saber dónde termina.
   * FECHA (medido en producción): ya NO se usa `updated_within`. Con él,
   *    ConversationFinder#conversations devuelve TODAS sin paginar (con avatares y etiquetas de cada una): 1,4 s con
   *    10 min, 3,3 s con 6 h y error 500 a los 15 s (Rack::Timeout) con 1 día o 7 días. Ahora la lista se pide como
   *    siempre, paginada de a 25, pero ordenada por última actividad (`sort_by=last_activity_at_desc`, SORT_OPTIONS de
   *    v4.17.1, leído en producción), y la respuesta se recorta en el navegador: solo quedan las de `last_activity_at`
   *    (el último mensaje) desde el corte. En cuanto una página trae una más vieja, las siguientes de esa lista se piden
   *    vacías (page=999999) y el scroll infinito termina (Chatwoot lo da por terminado con un payload vacío,
   *    conversationPage `setEndReached`). Mientras el filtro está puesto, el orden de la lista es el de última
   *    actividad; el title de la chapa lo dice. Se toca solo el GET de …/conversations (ni meta, ni search, ni filter).
   *    «Hoy» va desde las 00:00 del equipo de quien mira; «7 días» y «30 días», hacia atrás desde ahora.
   *  - NÚMEROS: sin fecha, de …/conversations/meta con el mismo filtro (estado, tipo, etiqueta). Con fecha, contando
   *    por páginas en el mismo orden hasta la primera más vieja que el corte, como mucho PAGINAS_CONTAR páginas: más
   *    allá se pinta «100+». También el de Mías: mientras haya fecha, su chapa nativa se tapa con la nuestra.
   *  - LO QUE NO SE PUEDE de forma exacta: con la etiqueta del MENÚ (la ruta), «Pendiente asignación inicial» se
   *    desactiva (no hay ruta unattended con etiqueta). Con atajos que no son solo etiquetas («Sin responder»,
   *    «Pendientes de gestión», «Calientes sin agendar»), el número de las pestañas es «—»: el de cada atajo sí está.
   * Los filtros activos se ven como chapas, cada una con su ✕, y en «Mostrando: …» con «Quitar filtros».: lo
   *    marcado (también la fecha) se guarda en este navegador; al recargar, la lista se vuelve a pedir una vez con los
   *    filtros, por si la primera petición salió antes que el script.
   */
  var ID_FILTROS = 'negocio-filtros';
  /** La línea «Mostrando: …» con «Quitar filtros», debajo de los atajos (o de los filtros si no hay atajos). */
  var ID_RESUMEN = 'negocio-resumen-filtros';
  /** En `.conversations-list-wrap` mientras hay algún filtro (la chapa nativa de Mías se tapa con la nuestra). */
  var ATR_FECHA = 'data-negocio-fecha';
  /** En la tarjeta de la lista que no cumple los filtros (p. ej. llegó por el websocket): se oculta. */
  var ATR_FUERA = 'data-negocio-fuera-filtro';
  var FECHAS = {
    hoy: { nombre: 'Hoy', desde: 'desde las 00:00 de hoy' },
    '7d': { nombre: 'Últimos 7 días', desde: 'en los últimos 7 días' },
    '30d': { nombre: 'Últimos 30 días', desde: 'en los últimos 30 días' },
  };
  var filtros = { fecha: null, etiquetas: null, cuentaEtiquetas: null, cuentaFrescas: null, pidiendoEtiquetas: false, opciones: null };

  /** páginas de 25 que se leen, como mucho, para contar por páginas (más allá, «100+»). */
  var PAGINAS_CONTAR = 4;
  /**
   * Por lista (su URL sin `page`): `fin`, ya se vio una que no cumple el orden (la fecha o los minutos de «Sin
   * responder»), así que las páginas siguientes van vacías; `ultimo`, la última que sí cumplió (ver recortarPagina).
   */
  var recorteLista = { fin: {}, ultimo: {} };

  /**
   * lo marcado, por cuenta, y guardado en este navegador (se recuerda al cambiar de bandeja o al recargar).
   * `etiquetas`: las del selector «Etiqueta…» y las de los atajos de una etiqueta; `listas`: las claves de los atajos de
   * «Sin responder» y de varias condiciones. `alCargar`: al recargar con filtros guardados, la primera lista de Chatwoot
   * pudo salir antes que este script: se vuelve a pedir una vez.
   */
  var CLAVE_FILTROS = 'negocio.bandeja.filtros.';
  var seleccion = { cuenta: null, etiquetas: [], listas: [], alCargar: false, ordenPuesto: false };

  /** El corte de la fecha elegida, en segundos (como `last_activity_at` de Chatwoot). */
  function corteFecha() {
    return Math.floor(Date.now() / 1000) - segundosFecha();
  }

  function segundosFecha() {
    if (filtros.fecha === '7d') return 7 * 86400;
    if (filtros.fecha === '30d') return 30 * 86400;
    var ahora = new Date();
    var cero = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    return Math.max(1, Math.ceil((ahora.getTime() - cero.getTime()) / 1000));
  }

  function etiquetaDeRuta() {
    var m = /^\/app\/accounts\/\d+\/label\/([^/]+)/.exec(window.location.pathname);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return null; }
  }

  /** Por qué no se puede activar la pestaña con los filtros puestos (null si se puede). */
  function bloqueoDe(clave) {
    if (PESTANAS[clave] && PESTANAS[clave].ruta === 'unattended' && etiquetaDeRuta() !== null) {
      return 'No se puede combinar con una etiqueta del menú de Chatwoot. Quita esa etiqueta para verla, o usa el filtro «Etiqueta…».';
    }
    return null;
  }

  // ──: los filtros como condiciones sobre cada conversación ──

  /** La condición de una etiqueta: la conversación la lleva. */
  function condEtiqueta(e) {
    return { pos: [e], neg: [], estados: null, sinAsesora: false, espera: null, desconocida: false };
  }

  /** ¿La conversación `c` (la de la lista de Chatwoot o la del store) cumple la condición? `ahora` en segundos. */
  function cumple(cond, c, ahora) {
    if (!c) return false;
    var labels = Array.isArray(c.labels) ? c.labels : [];
    if (cond.pos.length && !cond.pos.some(function (l) { return labels.indexOf(l) >= 0; })) return false;
    if (cond.neg.some(function (l) { return labels.indexOf(l) >= 0; })) return false;
    if (cond.estados && cond.estados.indexOf(c.status) < 0) return false;
    if (cond.sinAsesora && c.meta && c.meta.assignee) return false;
    if (cond.espera) {
      var w = Number(c.waiting_since);
      if (!(w > 0 && w <= ahora - cond.espera * 60)) return false;
    }
    return true;
  }

  function nombreEtiqueta(e) {
    var a = (general.atajos || []).filter(function (x) { return x.tipo === 'etiqueta' && x.etiqueta === e; })[0];
    return a ? a.nombre : e;
  }

  /**
   * [: combinación] (por defecto, «cualquiera de las marcadas»).
   * Lo marcado, en dos grupos. `o`: las etiquetas y las listas que exigen alguna etiqueta («Calientes sin agendar»):
   * se ven las que cumplen CUALQUIERA. `y`: las que no exigen etiqueta («Sin responder», «Pendientes de gestión»): se
   * ven solo esas, y de ellas las del grupo `o`.
   */
  function condicionesMarcadas() {
    var o = [];
    var y = [];
    seleccion.etiquetas.forEach(function (e) { o.push({ nombre: nombreEtiqueta(e), cond: condEtiqueta(e) }); });
    (general.atajos || []).forEach(function (a) {
      if (a.tipo === 'etiqueta' || seleccion.listas.indexOf(a.clave) < 0 || a.cond.desconocida) return;
      (a.cond.pos.length ? o : y).push({ nombre: a.nombre, cond: a.cond });
    });
    return { o: o, y: y };
  }

  /**
   * Los filtros puestos (atajos, etiquetas y fecha) como: lo que se le pide a Chatwoot (`etiquetas` en `labels[]`, que
   * Chatwoot junta con «cualquiera»: `tagged_with(labels, any: true)` en ConversationFinder; `estado`; `sinAsesora`;
   * `orden`), la condición exacta de cada conversación (`cumple`) y la parte que va en el orden de la lista
   * (`contiguo`: la primera que no la cumple marca el final). null sin filtros.
   */
  function criterio() {
    var m = condicionesMarcadas();
    var corte = filtros.fecha ? corteFecha() : null;
    if (!m.o.length && !m.y.length && corte === null) return null;
    var ahora = Date.now() / 1000;
    var espera = m.y.filter(function (x) { return x.cond.espera; })[0] || null;
    var etiquetas = [];
    m.o.forEach(function (x) { x.cond.pos.forEach(function (l) { if (etiquetas.indexOf(l) < 0) etiquetas.push(l); }); });
    var estado = null;
    m.y.forEach(function (x) { if (x.cond.estados && x.cond.estados.length === 1) estado = x.cond.estados[0]; });
    var limite = espera ? ahora - espera.cond.espera * 60 : null;
    return {
      etiquetas: etiquetas,
      estado: estado,
      sinAsesora: m.y.some(function (x) { return x.cond.sinAsesora; }),
      orden: espera ? 'waiting_since_asc' : corte !== null ? 'last_activity_at_desc' : null,
      contiguo: espera
        ? function (c) { var w = Number(c && c.waiting_since); return w > 0 && w <= limite; }
        : corte !== null ? function (c) { return Number(c && c.last_activity_at) >= corte; } : null,
      cumple: function (c) {
        if (m.o.length && !m.o.some(function (x) { return cumple(x.cond, c, ahora); })) return false;
        for (var i = 0; i < m.y.length; i++) if (!cumple(m.y[i].cond, c, ahora)) return false;
        return corte === null || Number(c && c.last_activity_at) >= corte;
      },
      // Solo etiquetas sueltas (sin excluir ninguna): el número de cada pestaña sale de un meta con `labels[]`.
      soloEtiquetas: !m.y.length && m.o.every(function (x) { return !x.cond.neg.length && !x.cond.estados && !x.cond.sinAsesora; }),
    };
  }

  function hayMarcadas() {
    return seleccion.etiquetas.length > 0 || seleccion.listas.length > 0;
  }
  /** Algún filtro que cambia lo que trae la lista (atajos, etiquetas o fecha). */
  function hayFiltroLista() {
    return hayMarcadas() || !!filtros.fecha;
  }
  function esperaMarcada() {
    return (general.atajos || []).some(function (a) { return a.tipo === 'espera' && seleccion.listas.indexOf(a.clave) >= 0; });
  }

  function cargarSeleccion() {
    var c = cuentaDeLaRuta();
    if (!c || seleccion.cuenta === c) return;
    var g = leerGuardado('localStorage', CLAVE_FILTROS + c) || {};
    var textos = function (x, re) { return Array.isArray(x) ? x.filter(function (t) { return typeof t === 'string' && re.test(t); }).slice(0, 30) : []; };
    seleccion.cuenta = c;
    seleccion.etiquetas = textos(g.etiquetas, /^[^\s]{1,80}$/);
    seleccion.listas = textos(g.listas, /^[a-z0-9:_-]{1,60}$/);
    filtros.fecha = FECHAS[g.fecha] ? g.fecha : null;
    seleccion.alCargar = hayFiltroLista();
  }
  function guardarSeleccion() {
    if (!seleccion.cuenta) return;
    guardarEn('localStorage', CLAVE_FILTROS + seleccion.cuenta, hayFiltroLista() ? { etiquetas: seleccion.etiquetas, listas: seleccion.listas, fecha: filtros.fecha } : null);
  }

  /**
   * La respuesta de una página de la lista con solo las que cumplen los filtros. En cuanto una no cumple la parte que va
   * en el orden (`contiguo`), las páginas siguientes de esa lista se piden vacías (fin del scroll). Chatwoot da la lista
   * por terminada con una página vacía (`SET_CONVERSATION_END_REACHED`): si una página llena se queda en nada sin haber
   * llegado al final, va la última que sí cumplió (ya está en la lista: el store no la repite) para que siga pidiendo.
   */
  function recortarPagina(j, r) {
    var p = j && j.data && j.data.payload;
    if (!Array.isArray(p)) return j;
    var quedan = [];
    var fin = false;
    for (var i = 0; i < p.length; i++) {
      if (r.criterio.contiguo && !r.criterio.contiguo(p[i])) { fin = true; break; }
      if (r.criterio.cumple(p[i])) quedan.push(p[i]);
    }
    if (fin) recorteLista.fin[r.clave] = true;
    else if (!quedan.length && p.length >= 25 && recorteLista.ultimo[r.clave]) quedan = [recorteLista.ultimo[r.clave]];
    if (quedan.length) recorteLista.ultimo[r.clave] = quedan[quedan.length - 1];
    j.data.payload = quedan;
    return j;
  }

  var descTexto = window.XMLHttpRequest ? Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText') : null;
  var descRespuesta = window.XMLHttpRequest ? Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response') : null;

  /** Que ESTA petición devuelva la página recortada (lo que lee axios: `responseText`, o `response` si es objeto). */
  function recortarRespuesta(xhr, r) {
    if (!descTexto || !descTexto.get || !descRespuesta || !descRespuesta.get) return;
    var hecho = null;
    var recortado = function (crudo) {
      if (hecho && hecho.de === crudo) return hecho.a;
      var a;
      try {
        a = typeof crudo === 'string' ? JSON.stringify(recortarPagina(JSON.parse(crudo), r)) : recortarPagina(crudo, r);
      } catch (e) {
        a = crudo;
      }
      hecho = { de: crudo, a: a };
      return a;
    };
    try {
      Object.defineProperty(xhr, 'responseText', {
        configurable: true,
        get: function () {
          var t = descTexto.get.call(this);
          return this.readyState === 4 && typeof t === 'string' && t ? recortado(t) : t;
        },
      });
      Object.defineProperty(xhr, 'response', {
        configurable: true,
        get: function () {
          var x = descRespuesta.get.call(this);
          return this.readyState === 4 && x && (typeof x === 'string' || typeof x === 'object') ? recortado(x) : x;
        },
      });
    } catch (e) { /* sin recorte: la lista sale sin filtrar */ }
  }

  /**
   * El GET de la lista (…/conversations) con los filtros: las etiquetas y las listas marcadas, en `labels[]`
   * (Chatwoot junta varias con «cualquiera»), el estado y «sin asesora» cuando la pestaña los deja abiertos, y el orden
   * de lo que va por tiempo; la respuesta se recorta en el navegador con la condición exacta (con fecha, paginada
   * y por última actividad, nunca `updated_within`).: `conversation_type=unattended` mientras manda «Pendiente
   * asignación inicial» en una línea. Lo demás, tal cual. Devuelve `{ url, recorte }`.
   */
  var xhrAbrirOriginal = window.XMLHttpRequest ? XMLHttpRequest.prototype.open : null;
  function conFiltros(url) {
    var u = new URL(url, window.location.href);
    if (u.origin !== window.location.origin || !/^\/api\/v1\/accounts\/\d+\/conversations$/.test(u.pathname)) return { url: url, recorte: null };
    var espera = esperaEnLinea();
    listaLinea.conEspera = espera; // lo que lleva la última petición de la lista (cuadrarListaEspera)
    var cr = criterio();
    // QA (#35): al pasar a una pestaña propia (todas son «de todas las asesoras»), el estado se pone antes
    // del clic en la «Todos» nativa y esa primera petición aún salía con Mías (`assignee_type=me`). Ya sale como la de la
    // pestaña, así que es idéntica a las del clic y se piden una sola vez (`xhrEnviar`).
    var aTodas = !!pestanas.activa && !pestanas.logrado && u.searchParams.get('assignee_type') === 'me' &&
      /(?:^|&)assignee_type=all(?:&|$)/.test(PESTANAS[pestanas.activa].consulta);
    if (aTodas) u.searchParams.set('assignee_type', 'all');
    if (!espera && !cr && !aTodas) return { url: url, recorte: null };
    if (espera) u.searchParams.set('conversation_type', 'unattended');
    var recorte = null;
    if (cr) {
      u.searchParams.delete('updated_within');
      var ya = u.searchParams.getAll('labels[]');
      cr.etiquetas.forEach(function (l) { if (ya.indexOf(l) < 0) u.searchParams.append('labels[]', l); });
      if (cr.estado && u.searchParams.get('status') === 'all') u.searchParams.set('status', cr.estado);
      if (cr.sinAsesora && (u.searchParams.get('assignee_type') || 'all') === 'all') u.searchParams.set('assignee_type', 'unassigned');
      if (cr.orden) u.searchParams.set('sort_by', cr.orden);
      var pagina = Number(u.searchParams.get('page') || 1);
      var sinPagina = new URL(u.toString());
      sinPagina.searchParams.delete('page');
      var claveLista = sinPagina.pathname + '?' + sinPagina.searchParams.toString();
      if (pagina <= 1) { delete recorteLista.fin[claveLista]; delete recorteLista.ultimo[claveLista]; } // una lista nueva empieza otra vez
      if (pagina > 1 && recorteLista.fin[claveLista]) u.searchParams.set('page', '999999'); // ya pasó el final: vacía
      else recorte = { criterio: cr, clave: claveLista };
    }
    var nueva = u.pathname + '?' + textoConsulta(u.searchParams);
    return { url: /^https?:/i.test(url) ? u.origin + nueva : nueva, recorte: recorte };
  }
  /** ¿Es la lista nativa (o su meta)? Mientras se pide, los números esperan. */
  function esDeLaLista(url) {
    try {
      var u = new URL(String(url), window.location.href);
      return u.origin === window.location.origin && /^\/api\/v1\/accounts\/\d+\/conversations(?:\/meta)?$/.test(u.pathname);
    } catch (e) {
      return false;
    }
  }
  /**
   * QA (#35/#36): Chatwoot pide la misma lista dos o tres veces seguidas al cambiar de pestaña, y en cada
   * conversación vuelve a pedir datos de la cuenta que no cambian en minutos. Un GET idéntico a otro que está en vuelo no
   * sale: espera al primero y recibe una copia de su respuesta (si el primero falla, sale el suyo de verdad). Los de la
   * cuenta (`ms` > 0) además se reusan durante `ms`. Solo estas rutas; todo lo demás, tal cual.
   */
  var REPETIBLES = [
    { re: /^\/api\/v1\/accounts\/\d+\/conversations$/, ms: 0 },
    { re: /^\/api\/v1\/accounts\/\d+\/(?:integrations\/apps|dashboard_apps|custom_attribute_definitions)$/, ms: 30000 },
  ];
  var xhrEnviarOriginal = window.XMLHttpRequest ? XMLHttpRequest.prototype.send : null;
  var xhrEnVuelo = {};
  var xhrGuardadas = {};
  function repetible(url) {
    try {
      var u = new URL(String(url), window.location.href);
      if (u.origin !== window.location.origin) return null;
      for (var i = 0; i < REPETIBLES.length; i++) if (REPETIBLES[i].re.test(u.pathname)) return { clave: u.pathname + u.search, ms: REPETIBLES[i].ms };
    } catch (e) { /* tal cual */ }
    return null;
  }
  /** Lo que lee axios de una respuesta (texto o cuerpo, estado y cabeceras). */
  function copiaDe(xhr) {
    var tipo = xhr.responseType || '';
    return {
      en: Date.now(), status: xhr.status, statusText: xhr.statusText, url: xhr.responseURL, cabeceras: xhr.getAllResponseHeaders(),
      texto: tipo === '' || tipo === 'text' ? xhr.responseText : null, respuesta: xhr.response,
    };
  }
  /** La petición que esperaba termina con la copia: mismos campos y los eventos de una respuesta de verdad. */
  function replicar(xhr, c) {
    if (xhr.readyState !== 1) return; // la cancelaron mientras esperaba
    var tipo = xhr.responseType || '';
    var cuerpo = c.texto === null ? c.respuesta : tipo === 'json' ? JSON.parse(c.texto) : c.texto;
    var fijar = function (k, v) { Object.defineProperty(xhr, k, { configurable: true, get: function () { return v; } }); };
    try {
      fijar('readyState', 4);
      fijar('status', c.status);
      fijar('statusText', c.statusText);
      fijar('responseURL', c.url);
      fijar('response', cuerpo);
      if (c.texto !== null) fijar('responseText', c.texto);
      xhr.getAllResponseHeaders = function () { return c.cabeceras; };
      xhr.getResponseHeader = function (n) {
        var m = new RegExp('^' + String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*(.*)$', 'im').exec(c.cabeceras || '');
        return m ? m[1].trim() : null;
      };
    } catch (e) {
      return false;
    }
    ['readystatechange', 'load', 'loadend'].forEach(function (t) { xhr.dispatchEvent(new Event(t)); });
    return true;
  }
  function xhrEnviar() {
    var r = this.__negocioRepetible;
    if (!r || detenido) return xhrEnviarOriginal.apply(this, arguments);
    var xhr = this;
    var args = arguments;
    var g = r.ms ? xhrGuardadas[r.clave] : null;
    if (g && Date.now() - g.en < r.ms) {
      setTimeout(function () { if (replicar(xhr, g) === false) xhrEnviarOriginal.apply(xhr, args); }, 0);
      return undefined;
    }
    var v = xhrEnVuelo[r.clave];
    if (v) { v.esperan.push({ xhr: xhr, args: args }); return undefined; }
    v = xhrEnVuelo[r.clave] = { esperan: [] };
    xhr.addEventListener('loadend', function () {
      if (xhrEnVuelo[r.clave] === v) delete xhrEnVuelo[r.clave];
      var c = xhr.status >= 200 && xhr.status < 300 ? copiaDe(xhr) : null;
      if (c && r.ms) xhrGuardadas[r.clave] = c;
      v.esperan.forEach(function (e) {
        if (!c || replicar(e.xhr, c) === false) { try { xhrEnviarOriginal.apply(e.xhr, e.args); } catch (err) { /* la cancelaron */ } }
      });
    }, { once: true });
    return xhrEnviarOriginal.apply(xhr, args);
  }
  if (xhrEnviarOriginal) XMLHttpRequest.prototype.send = xhrEnviar;

  function xhrAbrir(metodo, url) {
    var args = Array.prototype.slice.call(arguments);
    this.__negocioRepetible = null;
    if (!detenido && /^get$/i.test(String(metodo))) {
      try {
        var r = conFiltros(String(url));
        args[1] = r.url;
        this.__negocioRepetible = repetible(r.url);
        if (r.recorte) recortarRespuesta(this, r.recorte);
        if (esDeLaLista(url) && typeof this.addEventListener === 'function') {
          listaNativa.pidiendo++;
          listaNativa.desde = Date.now();
          this.addEventListener('loadend', function () {
            listaNativa.pidiendo = Math.max(0, listaNativa.pidiendo - 1);
            girarCola();
          });
        }
      } catch (e) { /* tal cual */ }
    }
    return xhrAbrirOriginal.apply(this, args);
  }
  if (xhrAbrirOriginal) XMLHttpRequest.prototype.open = xhrAbrir;

  /** Que ChatList vuelva a pedir su lista (onBasicFilterChange con el mismo estado → resetAndFetchData). */
  function refrescarLista() {
    var c = cabeceraDeLaLista();
    if (!c) return false;
    var estado = String(c.props.activeStatus || 'open');
    if (typeof c.emit === 'function') c.emit('basicFilterChange', estado, 'status');
    else c.vnode.props.onBasicFilterChange(estado, 'status');
    return true;
  }

  /**
   * Tras cambiar lo marcado: se guarda, «Sin responder» pone la lista por la que más espera (y al quitarla vuelve al orden
   * del negocio), Chatwoot vuelve a pedir su lista (cambiar el orden ya la pide) y se repinta.
   */
  function aplicarSeleccion() {
    guardarSeleccion();
    var pedida = false;
    if (esperaMarcada()) {
      if (ordenActual() !== 'waiting_since_asc' && cabeceraDeLaLista()) { ponerOrden('waiting_since_asc'); pedida = true; }
      seleccion.ordenPuesto = true;
    } else if (seleccion.ordenPuesto) {
      seleccion.ordenPuesto = false;
      if (ordenActual() === 'waiting_since_asc' && cabeceraDeLaLista()) { ponerOrden(ordenDelNegocio()); pedida = true; }
    }
    if (!pedida && !refrescarLista()) log('no encuentro ChatListHeader: la lista se filtrará en su próxima carga');
    pintarFiltros();
    programarNumeros();
    pintarLista();
  }

  function ponerFecha(valor) {
    var v = FECHAS[valor] ? valor : null;
    if (filtros.fecha === v) return;
    filtros.fecha = v;
    guardarSeleccion();
    if (!refrescarLista()) log('no encuentro ChatListHeader: la lista se filtrará por fecha en su próxima carga');
    programarNumeros();
    asegurarPestanas();
  }

  /** Marca o desmarca una etiqueta (selector «Etiqueta…» o atajo de una etiqueta). */
  function alternarEtiqueta(titulo) {
    var i = seleccion.etiquetas.indexOf(titulo);
    if (i >= 0) seleccion.etiquetas.splice(i, 1);
    else seleccion.etiquetas.push(titulo);
    aplicarSeleccion();
  }

  /** La etiqueta del menú de Chatwoot es una ruta: se quita con el $router, con la conversación abierta si la hay. */
  function ponerEtiqueta(titulo) {
    var cuenta = cuentaDeLaRuta();
    if (!cuenta) return;
    var c = conversacionActual();
    var destino = titulo
      ? '/app/accounts/' + cuenta + '/label/' + encodeURIComponent(titulo) + (c ? '/conversations/' + c.id : '')
      : '/app/accounts/' + cuenta + (c ? '/conversations/' + c.id : '/dashboard');
    if (destino !== window.location.pathname) navegar(destino);
  }

  /** «Quitar filtros»: atajos, etiquetas, fecha y la etiqueta del menú, de una vez. */
  function quitarFiltros() {
    seleccion.etiquetas = [];
    seleccion.listas = [];
    filtros.fecha = null;
    if (etiquetaDeRuta() !== null) ponerEtiqueta(null);
    aplicarSeleccion();
    asegurarPestanas();
  }

  function pedirEtiquetas() {
    var cuenta = cuentaDeLaRuta();
    if (!cuenta || filtros.pidiendoEtiquetas || filtros.cuentaFrescas === cuenta) return;
    // mientras llegan, las de la última vez (se pinta al instante).
    if (filtros.cuentaEtiquetas !== cuenta) {
      var guardadas = leerGuardado('localStorage', 'negocio.bandeja.etiquetas.' + cuenta);
      if (Array.isArray(guardadas)) {
        filtros.etiquetas = guardadas.filter(function (t) { return typeof t === 'string' && t; });
        filtros.cuentaEtiquetas = cuenta;
      }
    }
    filtros.pidiendoEtiquetas = true;
    chatwoot('GET', '/api/v1/accounts/' + cuenta + '/labels').then(
      function (j) {
        filtros.etiquetas = (j && Array.isArray(j.payload) ? j.payload : [])
          .map(function (l) { return String((l && l.title) || ''); })
          .filter(Boolean)
          .sort(function (a, b) { return a.localeCompare(b, 'es'); });
        filtros.cuentaEtiquetas = cuenta;
        filtros.cuentaFrescas = cuenta;
        filtros.pidiendoEtiquetas = false;
        guardarEn('localStorage', 'negocio.bandeja.etiquetas.' + cuenta, filtros.etiquetas);
        pintarFiltros();
      },
      function (err) {
        if (filtros.cuentaEtiquetas !== cuenta) filtros.etiquetas = [];
        filtros.cuentaEtiquetas = cuenta;
        filtros.cuentaFrescas = cuenta;
        filtros.pidiendoEtiquetas = false;
        log('no se pudo leer las etiquetas (' + err.message + '): no ofrezco el filtro de etiqueta');
        pintarFiltros();
      }
    );
  }

  /**
   * (complemento): en la lista de una línea (…/inbox/:id), qué canal es, con su nombre en Chatwoot
   * (así se distinguen varias cuentas de la misma red). Sale del `channel_type` de GET …/inboxes con la sesión de quien
   * mira (solo sus líneas): `Channel::Whatsapp` = WhatsApp por la API oficial de Meta, `Channel::Api` = las líneas por QR
   * (Evolution; también la bandeja de pruebas), `Channel::Instagram`, `Channel::FacebookPage`. Se guarda en el navegador
   * para pintarlo al instante; se vuelve a leer una vez por carga.
   */
  var CANALES = {
    'Channel::Whatsapp': { red: 'WhatsApp', tipo: 'API oficial', icono: 'whatsapp' },
    'Channel::Api': { red: 'WhatsApp', tipo: 'QR', icono: 'whatsapp' },
    'Channel::Instagram': { red: 'Instagram', tipo: '', icono: 'instagram' },
    'Channel::FacebookPage': { red: 'Facebook', tipo: '', icono: 'facebook' },
  };
  var lineasCw = { cuenta: null, frescas: null, lista: null, pidiendo: false };

  function pedirLineas() {
    var cuenta = cuentaDeLaRuta();
    if (!cuenta || lineasCw.pidiendo || lineasCw.frescas === cuenta) return;
    if (lineasCw.cuenta !== cuenta) {
      var guardadas = leerGuardado('localStorage', 'negocio.bandeja.lineas.' + cuenta);
      lineasCw.lista = Array.isArray(guardadas) ? guardadas : null;
      lineasCw.cuenta = cuenta;
    }
    lineasCw.pidiendo = true;
    chatwoot('GET', '/api/v1/accounts/' + cuenta + '/inboxes').then(
      function (j) {
        lineasCw.lista = (j && Array.isArray(j.payload) ? j.payload : []).map(function (b) {
          return { id: String(b && b.id), nombre: String((b && b.name) || '').slice(0, 80), canal: String((b && b.channel_type) || '') };
        });
        lineasCw.cuenta = cuenta;
        lineasCw.frescas = cuenta;
        lineasCw.pidiendo = false;
        guardarEn('localStorage', 'negocio.bandeja.lineas.' + cuenta, lineasCw.lista);
        pintarFiltros();
      },
      function () {
        lineasCw.frescas = cuenta; // sin reintentos en bucle: sin canal a la vista
        lineasCw.pidiendo = false;
      }
    );
  }

  /** {nombre, red, tipo, icono} de la línea elegida, o null (vista general, o sin saberlo). */
  function canalDeLaLinea() {
    var id = lineaDeRuta(window.location.pathname);
    if (id === null || !lineasCw.lista || lineasCw.cuenta !== cuentaDeLaRuta()) return null;
    var b = lineasCw.lista.filter(function (x) { return x.id === id; })[0];
    if (!b) return null;
    var c = CANALES[b.canal] || { red: 'Otro canal', tipo: '', icono: 'otro' };
    return { nombre: b.nombre, red: c.red, tipo: c.tipo, icono: c.icono };
  }

  function crearFiltros() {
    var caja = document.createElement('div');
    caja.id = ID_FILTROS;
    caja.setAttribute('role', 'group');
    caja.setAttribute('aria-label', 'Filtros de la vista activa');
    var etiqueta = document.createElement('select');
    etiqueta.className = 'negocio-select negocio-select--compacto';
    etiqueta.setAttribute('data-filtro', 'etiqueta');
    etiqueta.setAttribute('aria-label', 'Filtrar por etiquetas (se pueden elegir varias)');
    etiqueta.addEventListener('change', function () {
      var v = etiqueta.value;
      etiqueta.value = '';
      if (v) alternarEtiqueta(v);
    });
    var fecha = document.createElement('select');
    fecha.className = 'negocio-select negocio-select--compacto';
    fecha.setAttribute('data-filtro', 'fecha');
    fecha.setAttribute('aria-label', 'Filtrar por actividad');
    var vacia = document.createElement('option');
    vacia.value = '';
    vacia.textContent = 'Actividad…';
    fecha.appendChild(vacia);
    Object.keys(FECHAS).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = FECHAS[k].nombre;
      fecha.appendChild(o);
    });
    fecha.addEventListener('change', function () {
      var v = fecha.value;
      fecha.value = '';
      if (v) ponerFecha(v);
    });
    var orden = crearOrden(); // : llegada y sin respuesta
    var chapas = document.createElement('span');
    chapas.setAttribute('data-chapas', '');
    ['etiqueta', 'fecha'].forEach(function (tipo) {
      var chapa = document.createElement('span');
      chapa.setAttribute('data-chapa-filtro', tipo);
      chapa.hidden = true;
      var texto = document.createElement('span');
      var quitar = document.createElement('button');
      quitar.type = 'button';
      quitar.textContent = '✕';
      quitar.setAttribute('aria-label', tipo === 'etiqueta' ? 'Quitar la etiqueta del menú' : 'Quitar la fecha');
      quitar.addEventListener('click', function (ev) {
        ev.preventDefault();
        if (tipo === 'etiqueta') ponerEtiqueta(null);
        else ponerFecha(null);
      });
      chapa.appendChild(texto);
      chapa.appendChild(quitar);
      chapas.appendChild(chapa);
    });
    // una chapa por cada etiqueta elegida en «Etiqueta…» que no tiene su atajo a la vista.
    var marcadas = document.createElement('span');
    marcadas.setAttribute('data-chapas-sel', '');
    chapas.appendChild(marcadas);
    // el canal de la línea elegida (WhatsApp API oficial o QR, Instagram, Facebook) y su nombre.
    var canal = document.createElement('span');
    canal.setAttribute('data-canal', '');
    canal.hidden = true;
    var icono = document.createElement('i');
    icono.setAttribute('data-icono', '');
    icono.setAttribute('aria-hidden', 'true');
    var red = document.createElement('strong');
    red.setAttribute('data-red', '');
    var nombreLinea = document.createElement('span');
    nombreLinea.setAttribute('data-nombre-linea', '');
    canal.appendChild(icono);
    canal.appendChild(red);
    canal.appendChild(nombreLinea);
    // el aviso discreto de una línea sin IA (se ve solo en ella; ver pintarFiltros).
    var aviso = document.createElement('span');
    aviso.setAttribute('data-aviso-linea', '');
    aviso.setAttribute('role', 'note');
    aviso.hidden = true;
    aviso.textContent = LINEA_SOLO_ASESORAS;
    aviso.title = 'En esta línea no hay IA: atienden solo las asesoras.';
    caja.appendChild(canal);
    caja.appendChild(etiqueta);
    caja.appendChild(fecha);
    caja.appendChild(orden);
    caja.appendChild(chapas);
    caja.appendChild(aviso);
    return caja;
  }

  /** Las chapas de las etiquetas elegidas en «Etiqueta…» sin atajo a la vista (solo se rehacen si cambian). */
  function pintarChapasMarcadas(caja) {
    var cont = caja.querySelector('[data-chapas-sel]');
    if (!cont) return;
    var conAtajo = atajosVisibles().filter(function (a) { return a.tipo === 'etiqueta'; }).map(function (a) { return a.etiqueta; });
    var sueltas = seleccion.etiquetas.filter(function (e) { return conAtajo.indexOf(e) < 0; });
    var clave = sueltas.join('\n');
    if (cont.getAttribute('data-claves') === clave) return;
    cont.setAttribute('data-claves', clave);
    while (cont.firstChild) cont.removeChild(cont.firstChild);
    sueltas.forEach(function (e) {
      var chapa = document.createElement('span');
      chapa.setAttribute('data-chapa-filtro', 'sel-etiqueta');
      chapa.setAttribute('data-etiqueta', e);
      var texto = document.createElement('span');
      texto.textContent = 'Etiqueta: ' + e; // textContent: el título lo escribe un administrador
      var quitar = document.createElement('button');
      quitar.type = 'button';
      quitar.textContent = '✕';
      quitar.setAttribute('aria-label', 'Quitar la etiqueta ' + e);
      quitar.addEventListener('click', function (ev) {
        ev.preventDefault();
        alternarEtiqueta(e);
      });
      chapa.appendChild(texto);
      chapa.appendChild(quitar);
      cont.appendChild(chapa);
    });
  }

  /** Selectores y chapas según el estado (solo se escribe lo que cambia). */
  function pintarFiltros() {
    var caja = document.getElementById(ID_FILTROS);
    if (!caja) return;
    var etiquetaActiva = etiquetaDeRuta();
    var selEtiqueta = caja.querySelector('[data-filtro="etiqueta"]');
    var selFecha = caja.querySelector('[data-filtro="fecha"]');
    var opciones = (filtros.etiquetas || []).join('\n') + '|' + seleccion.etiquetas.join('\n');
    if (filtros.opciones !== opciones) {
      filtros.opciones = opciones;
      while (selEtiqueta.firstChild) selEtiqueta.removeChild(selEtiqueta.firstChild);
      var vacia = document.createElement('option');
      vacia.value = '';
      vacia.textContent = seleccion.etiquetas.length ? 'Etiquetas (' + seleccion.etiquetas.length + ')…' : 'Etiqueta…';
      selEtiqueta.appendChild(vacia);
      (filtros.etiquetas || []).forEach(function (t) {
        var o = document.createElement('option');
        o.value = t;
        // textContent: el título de la etiqueta lo escribe un administrador. ✓ = ya elegida (elegirla otra vez la quita).
        o.textContent = (seleccion.etiquetas.indexOf(t) >= 0 ? '✓ ' : '') + t;
        selEtiqueta.appendChild(o);
      });
    }
    var sinEtiquetas = !(filtros.etiquetas && filtros.etiquetas.length);
    if (selEtiqueta.disabled !== sinEtiquetas) selEtiqueta.disabled = sinEtiquetas;
    ponerAtributo(selFecha, 'hidden', filtros.fecha ? '' : null);
    var chE = caja.querySelector('[data-chapa-filtro="etiqueta"]');
    var chF = caja.querySelector('[data-chapa-filtro="fecha"]');
    ponerAtributo(chE, 'hidden', etiquetaActiva !== null ? null : '');
    ponerTexto(chE.firstElementChild, etiquetaActiva !== null ? 'Etiqueta del menú: ' + etiquetaActiva : '');
    ponerAtributo(chF, 'hidden', filtros.fecha ? null : '');
    ponerTexto(chF.firstElementChild, filtros.fecha ? 'Actividad: ' + FECHAS[filtros.fecha].nombre.toLowerCase() : '');
    ponerAtributo(chF, 'title', filtros.fecha ? 'Con su último mensaje ' + FECHAS[filtros.fecha].desde + '. Mientras está puesto, primero salen las más recientes.' : null);
    pintarChapasMarcadas(caja);
    var cn = canalDeLaLinea();
    var chC = caja.querySelector('[data-canal]');
    ponerAtributo(chC, 'hidden', cn ? null : '');
    ponerAtributo(chC, 'data-icono-red', cn ? cn.icono : null);
    ponerTexto(chC.querySelector('[data-red]'), cn ? cn.red + (cn.tipo ? ' · ' + cn.tipo : '') : '');
    ponerTexto(chC.querySelector('[data-nombre-linea]'), cn ? cn.nombre : ''); // textContent: el nombre lo escribe un administrador
    ponerAtributo(chC, 'aria-label', cn ? 'Línea: ' + cn.nombre + ', canal ' + cn.red + (cn.tipo ? ' ' + cn.tipo : '') : null);
    ponerAtributo(caja.querySelector('[data-aviso-linea]'), 'hidden', lineaSinIa() ? null : ''); //
    pintarOrden(caja);
    pintarAtajos(); // : dependen de las etiquetas de la cuenta y de lo marcado
    pintarResumen();
  }

  /** «Mostrando: …» y «Quitar filtros», a la vista mientras haya algún filtro. */
  function asegurarResumen(despuesDe) {
    var r = document.getElementById(ID_RESUMEN);
    if (!r) {
      r = document.createElement('div');
      r.id = ID_RESUMEN;
      r.setAttribute('aria-live', 'polite');
      var texto = document.createElement('span');
      texto.setAttribute('data-texto', '');
      var quitar = document.createElement('button');
      quitar.type = 'button';
      quitar.setAttribute('data-quitar-filtros', '');
      quitar.textContent = 'Quitar filtros';
      quitar.addEventListener('click', function (ev) {
        ev.preventDefault();
        quitarFiltros();
      });
      r.appendChild(texto);
      r.appendChild(quitar);
    }
    if (r.previousElementSibling !== despuesDe) despuesDe.parentNode.insertBefore(r, despuesDe.nextSibling);
    pintarResumen();
  }

  function textoResumen() {
    var m = condicionesMarcadas();
    var o = m.o.map(function (x) { return x.nombre; });
    var y = m.y.map(function (x) { return x.nombre; });
    var partes = [];
    if (y.length) partes.push(y.join(' y '));
    if (o.length) {
      var deO = o.length === 1 ? o[0] : 'cualquiera de: ' + o.join(', ');
      partes.push(y.length ? 'y de esas, ' + deO : deO);
    }
    var t = partes.join(', ');
    var etq = etiquetaDeRuta();
    var extra = [];
    if (etq !== null) extra.push('etiqueta del menú: ' + etq);
    if (filtros.fecha) extra.push('actividad: ' + FECHAS[filtros.fecha].nombre.toLowerCase());
    if (!t && !extra.length) return '';
    if (!t) return 'Mostrando: ' + extra.join(' · ');
    return (o.length > 1 && !y.length ? 'Mostrando las que tengan ' : 'Mostrando: ') + t + (extra.length ? ' · ' + extra.join(' · ') : '');
  }

  function pintarResumen() {
    var r = document.getElementById(ID_RESUMEN);
    if (!r) return;
    var t = textoResumen();
    ponerAtributo(r, 'hidden', t ? null : '');
    ponerTexto(r.querySelector('[data-texto]'), t);
  }

  /** La fila de filtros justo debajo de las pestañas, la marca de filtros en la lista y, al recargar, la lista otra vez. */
  function asegurarFiltros(s) {
    cargarSeleccion();
    var caja = document.getElementById(ID_FILTROS);
    if (!caja) caja = crearFiltros();
    if (caja.previousElementSibling !== s.caja) s.envoltura.insertBefore(caja, s.caja.nextSibling);
    ponerAtributo(s.envoltura, ATR_FECHA, hayFiltroLista() ? filtros.fecha || 'filtros' : null);
    pedirEtiquetas();
    if (lineaDeRuta(window.location.pathname) !== null) pedirLineas(); // : el canal, solo en la lista de una línea
    pintarFiltros();
    asegurarAtajos(caja);
    asegurarResumen(document.getElementById(ID_ATAJOS) || caja);
    if (seleccion.alCargar && cabeceraDeLaLista()) {
      seleccion.alCargar = false;
      aplicarSeleccion();
    }
  }

  /** ¿Solo cambia la etiqueta (Todas ↔ etiqueta, o una etiqueta por otra)? Entonces la pestaña activa sigue. */
  function soloCambiaEtiqueta(a, b) {
    var lista = /^\/app\/accounts\/\d+(?:\/inbox\/\d+|\/label\/[^/]+)?$/;
    return lista.test(String(a || '')) && lista.test(String(b || ''));
  }

  /** Al tocar Mías (la única nativa a la vista) mientras manda una nuestra: Mías, «Abiertas» y la ruta de antes. */
  var alPulsarNativa = function (ev) {
    if (!pestanas.activa || detenido) return;
    var t = ev.target;
    var li = t && t.closest ? t.closest('li[' + ATR_NATIVA + ']') : null;
    if (li && li.getAttribute(ATR_NATIVA) === 'me') desactivarPestana(true);
  };

  function quitarPestanas() {
    desactivarPestana(false);
    var barra = document.getElementById(ID_FILTROS);
    if (barra) barra.remove();
    var filaAtajos = document.getElementById(ID_ATAJOS);
    if (filaAtajos) filaAtajos.remove();
    var resumen = document.getElementById(ID_RESUMEN);
    if (resumen) resumen.remove();
    var ayuda = document.getElementById(ID_AYUDA_ATAJOS);
    if (ayuda) ayuda.remove();
    Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_FUERA + ']'), function (el) { el.removeAttribute(ATR_FUERA); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-negocio-chapa-mias]'), function (el) { el.remove(); });
    Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_FECHA + ']'), function (el) { el.removeAttribute(ATR_FECHA); });
    pestanas.restaurar = null;
    Object.keys(PESTANAS).forEach(function (clave) {
      var li = document.getElementById(PESTANAS[clave].id);
      if (li) li.remove();
    });
    Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_NATIVA + '], [' + ATR_PESTANAS + ']'), function (el) {
      el.removeAttribute(ATR_NATIVA);
      el.removeAttribute(ATR_PESTANAS);
    });
  }

  // ───────────────────────────── 10. La bandeja de las asesoras ─────────────────────────────

  /**
   * lo que pidió el negocio en las reuniones del 18 y (lista única, filas 20, 21, 23, 24, 25 y 27).
   *
   * cambia lo de abajo en tres cosas: tocar un atajo lo MARCA (varios a la vez, «cualquiera de las
   *    marcadas»; ver condicionesMarcadas) en vez de navegar a la ruta de la etiqueta o abrir una carpeta; cada número es de
   *    la vista activa (también en «Pendiente asignación inicial») y se pide en segundo plano con caché corta; y la
   *    explicación de cada atajo está en el «?» del final de la fila (no en el cursor ni en un `title`).
   *  ATAJOS (filas 21, 23, 24 y 27). Una fila debajo de los filtros con las etiquetas de comportamiento que ya ponen el
   *    CRM y la IA («Agendó con la IA», «Calientes», «Agenda una asesora», «Pide una persona», «Tibios», «Fríos»), cada una
   *    con cuántas conversaciones de la VISTA ACTIVA la llevan. El catálogo lo da el CRM (`atajos` de /interruptores,
   *    `backend/src/modulos/chatwoot-botones/atajos-bandeja.ts`); aquí no hay ninguna lista de etiquetas. Solo se
   *    enseñan las que existen en la cuenta. Tocar uno = la ruta nativa `…/label/:etiqueta` (exacta en el servidor y sin
   *    soltar la pestaña, como el selector «Etiqueta…»); tocarlo otra vez lo quita. Así, dentro de «La lleva la IA» se
   *    ve quién ya agendó aunque siga con la IA, y cuántas son las calientes de esas cientos. No depende de las
   * «Carpetas» de cada persona (que solo tienen las cuentas que existían y que a las asesoras se les
   *    ocultan), así que funciona igual para todos. Cada número es GET …/conversations/meta con la sesión de quien mira
   *    (Chatwoot cuenta solo lo de sus líneas): `mine_count` en Mías, `all_count` en las propias. En «Pendiente asignación
   *    inicial» no se puede combinar con etiqueta (unattended no la admite en 4.17.1): los atajos se ven desactivados.
   * NÚMEROS ÚTILES (fila 24). «La lleva la IA» y «Todos» ya no enseñan su total (284 y 2.397: crecen sin
   *    parar y no dicen qué revisar); el total sigue en su `title`. Lo que hay que gestionar lo cuentan los atajos.
   *  ORDEN (fila 23: hora de llegada y sin respuesta). Un selector a la vista con cuatro órdenes nativos de Chatwoot
   *    (ConversationFinder::SORT_OPTIONS): última actividad, llegada más antigua o más nueva, y la que más espera
   *    respuesta (waiting_since). Hace lo mismo que «Ordenar por» del desplegable nativo (ChatList#onBasicFilterChange
   *    con tipo `sort` y `setChatSortFilter` en el store, que ordena la lista en el navegador); no guarda uiSettings.
   * TEMPERATURA SIN RUIDO (fila 20). Chatwoot deja un mensaje de actividad cada vez que el CRM cambia una
   *    etiqueta y su API no permite evitarlo (`Current.user` es la cuenta del CRM o el bot: activity_message_handler.rb).
   *    Aquí se ocultan, solo a la vista, las actividades de una cuenta «Sistema · …» que solo ponen o quitan frio, tibio
   *    o caliente. La app móvil de Chatwoot sí las enseña.
   *  FICHA ABIERTA (fila 25). Al abrir una conversación (ancho ≥ 768 px, el SMALL_SCREEN_BREAKPOINT de Chatwoot), si el
   *    panel del contacto está cerrado, se abre con su propio botón (SidepanelSwitch.vue: `i-ph-user-bold`, que pone
   *    is_contact_sidebar_open). Si la asesora lo cierra, se queda cerrado en esa conversación. El botón va en azul y
   *    con la palabra «Ficha», para que se encuentre.
   *
   * (filas 23, 24, 25 y 27). Lo que se ve lo elige el negocio en el CRM («Etiquetas de Chatwoot ›
   *    Bandeja de las asesoras»): qué listas, con qué nombre y qué explicación (el `title`), en qué orden; los minutos de
   *    «Sin responder»; el orden de la lista al entrar (`bandeja.orden`, una vez por carga y solo si la persona no eligió
   *    otro) y si la ficha se abre sola (`bandeja.fichaAbierta`). Tres tipos de lista:
   * etiqueta: como (filtra la vista activa por la ruta nativa; el número, de la vista activa);
   *    · espera («Sin responder»): las abiertas cuyo `waiting_since` pasa de N minutos, contadas sobre la lista ordenada
   *      por `waiting_since_asc` (hasta 100; más, «100+»). Chatwoot no tiene filtro por minutos de espera
   *      (lib/filters/filter_keys.yml): al tocarla, la lista se ordena por la que más espera;
   *    · carpeta («Pendientes de gestión», «Calientes sin agendar»): varias condiciones. El número es el del filtro
   *      avanzado (POST …/conversations/filter con la sesión de quien mira: todas sus líneas) y al tocarla se abre SU
   *      carpeta (…/custom_view/:id). Sin su carpeta se ve con su número y no abre.
   *    CARPETAS DE CADA PERSONA (`bandeja.carpetas`, de `CRM_BANDEJA_CARPETAS`). Una carpeta (CustomFilter) es de un
   *    usuario y la API la crea para quien llama (custom_filters_controller.rb): por eso las crea este script, con la
   *    sesión de cada persona, al entrar. Las nuestras llevan en `query` la marca `negocio_vista` (la clave de la lista);
   *    solo esas se crean, se cambian o se quitan. Una carpeta de la persona con el mismo nombre se usa y no se toca.
   *    `apagado`: solo lee (para abrir las que ya existan); `simular`: dice en la consola lo que haría; `encendido`:
   *    las deja como dice el CRM. Como mucho cada 10 minutos, con un candado de 60 s entre pestañas del mismo navegador.
   *    En la vista de una carpeta Chatwoot no enseña pestañas ni filtros (ChatList.vue): se vuelve con el menú.
   */
  var ID_ATAJOS = 'negocio-atajos';
  /** la ayuda de los atajos, en un «?» pequeño aparte (no en el cursor ni en un `title`). */
  var ID_AYUDA_ATAJOS = 'negocio-atajos-ayuda';
  var ATR_ACTIVIDAD_OCULTA = 'data-negocio-actividad-oculta';
  var ATR_BOTON_FICHA = 'data-negocio-boton-ficha';
  var ORDENES = [
    { valor: 'last_activity_at_desc', nombre: 'Orden: última actividad' },
    { valor: 'created_at_asc', nombre: 'Llegada: más antiguas primero' },
    { valor: 'created_at_desc', nombre: 'Llegada: más nuevas primero' },
    { valor: 'waiting_since_asc', nombre: 'Sin respuesta: la que más espera' },
  ];
  /** La actividad de una cuenta de sistema que solo pone o quita temperatura (locale es y en de Chatwoot 4.17.1). */
  var ACTIVIDAD_TEMPERATURA = /^Sistema · .+ (?:agregó|eliminó a|added|removed) (?:frio|tibio|caliente)(?:, (?:frio|tibio|caliente))*$/;
  var atajos = { ayudaAbierta: false };
  var panelFicha = { conversacion: null };
  /** el orden que eligió el negocio se pone una sola vez por carga de la página (la persona puede cambiarlo). */
  var ordenInicial = { puesto: false };
  /**
   * las carpetas de Chatwoot de quien mira. `ids`: clave de la lista → id de su carpeta, para abrirla. Las
   * nuestras llevan en su `query` la marca `negocio_vista` (la clave de la lista); las demás son de la persona y no se tocan.
   */
  var carpetas = { cuenta: null, ids: {}, porNombre: {}, leyendo: false, sincronizadoEn: 0, firma: null };
  var MARCA_CARPETA = 'negocio_vista';
  var CADA_MS_CARPETAS = 10 * 60 * 1000;
  var CANDADO_CARPETAS = 'negocio.carpetas.candado';
  /** el catálogo de la última vez (lo que mandó el CRM), para pintar los atajos al instante al recargar. */
  var CLAVE_CATALOGO = 'negocio.bandeja.catalogo';

  function tipoValido(t) { return t === 'etiqueta' || t === 'carpeta' || t === 'espera'; }

  /**
   * lo que pide una lista como condición sobre cada conversación (`pos`: alguna de esas etiquetas; `neg`: ninguna
   * de esas; `estados`; `sinAsesora`; `espera`: minutos). Las condiciones de carpeta que se entienden son las del catálogo
   * del CRM (`catalogo-vistas.ts`): etiquetas `equal_to` (una condición) y `not_equal_to`, estado `equal_to` y asesora
   * `is_not_present`, unidas con «y». Otra cosa queda `desconocida`: esa lista se cuenta con el filtro avanzado y al
   * tocarla abre su carpeta (si la hay).
   */
  function condDe(tipo, etiqueta, payload, minutos) {
    if (tipo === 'etiqueta') return condEtiqueta(etiqueta);
    if (tipo === 'espera') return { pos: [], neg: [], estados: ['open'], sinAsesora: false, espera: minutos, desconocida: false };
    var c = { pos: [], neg: [], estados: null, sinAsesora: false, espera: null, desconocida: false };
    var positivas = 0;
    (payload || []).forEach(function (p, i) {
      var vals = Array.isArray(p.values) ? p.values.map(String) : [];
      var ultima = i === payload.length - 1;
      if (!ultima && p.query_operator !== 'and') c.desconocida = true;
      if (p.attribute_key === 'labels' && p.filter_operator === 'equal_to' && vals.length) { c.pos = vals; positivas++; }
      else if (p.attribute_key === 'labels' && p.filter_operator === 'not_equal_to' && vals.length) c.neg = c.neg.concat(vals);
      else if (p.attribute_key === 'status' && p.filter_operator === 'equal_to' && vals.length) c.estados = vals;
      else if (p.attribute_key === 'assignee_id' && p.filter_operator === 'is_not_present') c.sinAsesora = true;
      else c.desconocida = true;
    });
    if (positivas > 1) c.desconocida = true;
    return c;
  }

  /**
   * El catálogo que manda el CRM, validado; null si no lo manda (un CRM anterior a: no hay fila). mandaba
   * solo `{etiqueta, nombre, titulo}`: eso es una lista de una etiqueta. añade `clave`, `tipo`, `requiere`,
   * `consulta` (las condiciones de su carpeta) y `minutos` («Sin responder»).
   */
  function leerAtajos(lista) {
    if (!Array.isArray(lista)) return null;
    var etiquetaBuena = function (e) { return typeof e === 'string' && /^[a-z0-9_-]{1,50}$/.test(e); };
    return lista
      .map(function (a) {
        if (!a || typeof a.nombre !== 'string' || !a.nombre) return null;
        var tipo = tipoValido(a.tipo) ? a.tipo : 'etiqueta';
        if (tipo === 'etiqueta' && !etiquetaBuena(a.etiqueta)) return null;
        var clave = typeof a.clave === 'string' && /^[a-z0-9:_-]{1,60}$/.test(a.clave) ? a.clave : tipo === 'etiqueta' ? a.etiqueta : null;
        if (!clave) return null;
        var payload = a.consulta && Array.isArray(a.consulta.payload) ? a.consulta.payload.filter(function (c) { return c && typeof c.attribute_key === 'string'; }) : null;
        if (tipo === 'carpeta' && !(payload && payload.length)) return null;
        var minutos = Number(a.minutos);
        if (tipo === 'espera' && !(Number.isInteger(minutos) && minutos >= 1 && minutos <= 1440)) return null;
        var requiere = Array.isArray(a.requiere) ? a.requiere.filter(etiquetaBuena) : tipo === 'etiqueta' ? [a.etiqueta] : [];
        return {
          clave: clave,
          tipo: tipo,
          etiqueta: tipo === 'etiqueta' ? a.etiqueta : null,
          nombre: String(a.nombre).slice(0, 40),
          titulo: typeof a.titulo === 'string' ? a.titulo.slice(0, 240) : '',
          requiere: requiere,
          payload: payload && payload.length ? payload : null,
          minutos: tipo === 'espera' ? minutos : null,
          cond: condDe(tipo, a.etiqueta, payload, minutos),
        };
      })
      .filter(Boolean);
  }

  /** El id del botón: la etiqueta en las de una etiqueta (como), la clave en las demás. */
  function idAtajo(a) { return a.tipo === 'etiqueta' ? a.etiqueta : a.clave; }

  /** Los atajos que se enseñan: los del CRM cuyas etiquetas existen en la cuenta. */
  function atajosVisibles() {
    if (!general.atajos || !filtros.etiquetas || filtros.cuentaEtiquetas !== cuentaDeLaRuta()) return [];
    return general.atajos.filter(function (a) {
      return a.requiere.every(function (e) { return filtros.etiquetas.indexOf(e) >= 0; });
    });
  }

  /** ¿Está marcado? (los de una etiqueta, por su etiqueta: es la misma que la del selector «Etiqueta…»). */
  function atajoMarcado(a) {
    return a.tipo === 'etiqueta' ? seleccion.etiquetas.indexOf(a.etiqueta) >= 0 : seleccion.listas.indexOf(a.clave) >= 0;
  }

  /**
   * La vista activa sobre la que cuentan los atajos (también «Pendiente asignación inicial»; la etiqueta va en la
   * petición de la lista, que la admite con unattended) y qué número de meta leer. Sin la etiqueta del menú: cada atajo
   * cuenta lo suyo en la pestaña y la línea. [: qué cuenta cada cápsula] (por defecto, la vista activa).
   */
  function vistaDeLosAtajos() {
    var clave = pestanas.activa || 'mias';
    var p = new URLSearchParams(consultaNumero(clave));
    p.delete('labels[]');
    return { q: textoConsulta(p), campo: pestanas.activa ? 'all_count' : 'mine_count' };
  }

  function claveAtajo(a) {
    var v = vistaDeLosAtajos();
    return 'a|' + cuentaDeLaRuta() + '|' + idAtajo(a) + '|' + JSON.stringify(a.cond) + '|' + v.q + '|' + claveFecha();
  }

  /**
   * Los números de los atajos que faltan o ya no están frescos (ver programarNumeros).: todos en UNA
   * llamada al CRM, que los cuenta en Chatwoot con la sesión de quien mira, con caché corta y tope de peticiones
   * (`backend/src/modulos/chatwoot-botones/conteos-atajos.ts`, el único sitio donde se cuenta). Va en la misma cola que los
   * números de las pestañas: detrás de la lista de Chatwoot.
   */
  function programarAtajos() {
    var vista = vistaDeLosAtajos();
    var faltan = atajosVisibles().filter(function (a) {
      var k = claveAtajo(a);
      return !esFresco(k) && !numeros.enVuelo[k];
    });
    if (!faltan.length || !API_CONTEOS) return;
    var claves = faltan.map(claveAtajo);
    var corte = filtros.fecha ? corteFecha() : null;
    encolar('lote|' + claves.join('¦'), 1, function () {
      claves.forEach(function (k) { numeros.enVuelo[k] = true; });
      var soltar = function (conteos) {
        faltan.forEach(function (a, i) {
          delete numeros.enVuelo[claves[i]];
          var c = conteos && conteos[a.clave];
          apuntarNumero(claves[i], c && typeof c.n === 'number' ? c : null);
        });
      };
      return crm('POST', API_CONTEOS, {
        q: vista.q,
        campo: vista.campo,
        corte: corte,
        atajos: faltan.map(function (a) { return { clave: a.clave, cond: a.cond, payload: a.cond.desconocida ? a.payload : null }; }),
      }).then(function (j) { soltar(j && j.conteos); }, function (e) { soltar(null); throw e; });
    });
  }

  function crearAtajos() {
    var fila = document.createElement('div');
    fila.id = ID_ATAJOS;
    fila.setAttribute('role', 'group');
    fila.setAttribute('aria-label', 'Para gestionar (se pueden marcar varios)');
    var botones = document.createElement('div');
    botones.setAttribute('data-botones', '');
    var ayuda = document.createElement('button');
    ayuda.type = 'button';
    ayuda.setAttribute('data-ayuda-atajos', '');
    ayuda.setAttribute('aria-expanded', 'false');
    ayuda.setAttribute('aria-controls', ID_AYUDA_ATAJOS);
    ayuda.setAttribute('aria-label', 'Qué es cada botón');
    ayuda.textContent = '?';
    ayuda.addEventListener('click', function (ev) {
      ev.preventDefault();
      atajos.ayudaAbierta = !atajos.ayudaAbierta;
      pintarAtajos();
    });
    var caja = document.createElement('div');
    caja.id = ID_AYUDA_ATAJOS;
    caja.hidden = true;
    fila.appendChild(botones);
    fila.appendChild(ayuda);
    fila.appendChild(caja);
    return fila;
  }

  /** La fila justo debajo de la de filtros (o se quita si el CRM no manda atajos). */
  function asegurarAtajos(filtrosCaja) {
    var fila = document.getElementById(ID_ATAJOS);
    if (!general.atajos || !general.atajos.length) {
      if (fila) fila.remove();
      return;
    }
    if (!fila) fila = crearAtajos();
    if (fila.previousElementSibling !== filtrosCaja) filtrosCaja.parentNode.insertBefore(fila, filtrosCaja.nextSibling);
    pintarAtajos();
    leerCarpetas();
  }

  /** El orden al que se vuelve desde «Sin responder»: el que eligió el negocio (o el de Chatwoot). */
  function ordenDelNegocio() {
    var o = general.bandeja && general.bandeja.orden;
    return ORDENES.some(function (x) { return x.valor === o; }) ? o : 'last_activity_at_desc';
  }

  /**
   * tocar un atajo lo marca o lo desmarca, y se pueden marcar varios (ver condicionesMarcadas). Todos responden:
   * uno con 0 se marca igual y la lista sale vacía. Solo una lista con condiciones que este script no entiende (ninguna
   * del catálogo actual) abre su carpeta, o lo explica si no la hay.
   */
  function tocarAtajo(a) {
    if (a.tipo === 'etiqueta') { alternarEtiqueta(a.etiqueta); return; }
    if (a.cond.desconocida) {
      var id = carpetas.cuenta === cuentaDeLaRuta() ? carpetas.ids[a.clave] : null;
      if (id) navegar('/app/accounts/' + cuentaDeLaRuta() + '/custom_view/' + id);
      else avisoBreve('«' + a.nombre + '» no se puede filtrar desde aquí. Usa los filtros de etiqueta y actividad.');
      return;
    }
    var i = seleccion.listas.indexOf(a.clave);
    if (i >= 0) seleccion.listas.splice(i, 1);
    else {
      // «Abiertas» y «Resueltas» (solo estado) se excluyen: marcar una quita la otra.
      if (soloEstado(a)) {
        seleccion.listas = seleccion.listas.filter(function (k) {
          var o = (general.atajos || []).filter(function (x) { return x.clave === k; })[0];
          return !(o && soloEstado(o));
        });
      }
      seleccion.listas.push(a.clave);
    }
    aplicarSeleccion();
  }

  /** Una lista que solo pide un estado (sin etiquetas, asesora ni espera). */
  function soloEstado(a) {
    var c = a.cond;
    return a.tipo === 'carpeta' && !!c && !c.desconocida && !!c.estados && !c.pos.length && !c.neg.length && !c.sinAsesora && !c.espera;
  }

  /** La ayuda del «?»: cómo se combinan y qué es cada botón (textos del CRM, con textContent). */
  function pintarAyudaAtajos(caja, lista) {
    var clave = lista.map(function (a) { return a.nombre + '\u0001' + a.titulo; }).join('\u0002');
    if (caja.getAttribute('data-claves') === clave) return;
    caja.setAttribute('data-claves', clave);
    while (caja.firstChild) caja.removeChild(caja.firstChild);
    var y = lista.filter(function (a) { return a.tipo !== 'etiqueta' && !a.cond.pos.length && !a.cond.desconocida; }).map(function (a) { return '«' + a.nombre + '»'; });
    var reglas = [
      'Toca uno o varios botones. Con varios marcados se ven las conversaciones que tengan cualquiera de ellos.',
      y.length ? y.join(' y ') + (y.length > 1 ? ' se suman de otra forma: muestran solo esas' : ' se suma de otra forma: muestra solo esas') + ', y de ellas las de los demás botones marcados.' : '',
      'El número de cada botón cuenta las conversaciones de la pestaña y la línea en que estás (y de la fecha, si elegiste una).',
      'Tocar otra vez un botón lo quita. «Quitar filtros» los quita todos. Lo marcado se recuerda en este navegador.',
    ];
    reglas.filter(Boolean).forEach(function (t) {
      var p = document.createElement('p');
      p.textContent = t;
      caja.appendChild(p);
    });
    var dl = document.createElement('dl');
    lista.forEach(function (a) {
      var dt = document.createElement('dt');
      dt.textContent = a.nombre;
      var dd = document.createElement('dd');
      dd.textContent = a.titulo || '—';
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    caja.appendChild(dl);
  }

  /** Un botón por atajo, con su número; solo se escribe lo que cambia. */
  function pintarAtajos() {
    var fila = document.getElementById(ID_ATAJOS);
    if (!fila) return;
    var botones = fila.querySelector('[data-botones]');
    var lista = atajosVisibles();
    ponerAtributo(fila, 'hidden', lista.length ? null : '');
    var claves = lista.map(function (a) { return a.tipo + ':' + idAtajo(a) + ':' + a.nombre; }).join(',');
    if (botones.getAttribute('data-claves') !== claves) {
      while (botones.firstChild) botones.removeChild(botones.firstChild);
      lista.forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('data-atajo', idAtajo(a));
        b.setAttribute('data-tipo', a.tipo);
        var marca = document.createElement('span');
        marca.setAttribute('data-marca', '');
        marca.setAttribute('aria-hidden', 'true'); // el ✓ lo pone el CSS (::before): el texto del botón es su nombre y su número
        var nombre = document.createElement('span');
        nombre.setAttribute('data-nombre', '');
        nombre.textContent = a.nombre; // textContent: el texto lo manda el CRM
        var n = document.createElement('span');
        n.setAttribute('data-n', '');
        b.appendChild(marca);
        b.appendChild(nombre);
        b.appendChild(n);
        b.addEventListener('click', function (ev) {
          ev.preventDefault();
          tocarAtajo(a);
        });
        botones.appendChild(b);
      });
      botones.setAttribute('data-claves', claves);
    }
    lista.forEach(function (a) {
      var b = botones.querySelector('[data-atajo="' + idAtajo(a) + '"]');
      if (!b) return;
      var d = numeroDe(claveAtajo(a));
      var n = d ? d.n : null;
      var activo = atajoMarcado(a);
      ponerAtributo(b, 'data-activo', activo ? '1' : null);
      ponerAtributo(b, 'aria-pressed', activo ? 'true' : 'false');
      ponerAtributo(b, 'data-hay', typeof n === 'number' && n > 0 ? '1' : null);
      ponerAtributo(b, 'data-cero', n === 0 ? '1' : null);
      ponerAtributo(b, 'data-viejo', d && !esFresco(claveAtajo(a)) ? '1' : null);
      // Un número que no se pudo leer no se pinta (antes salía «?», que se confundía con una ayuda); lo dice su aria-label.
      var texto = n === null ? '…' : n < 0 ? '' : String(n) + (d.mas ? '+' : '');
      ponerAtributo(b, 'data-falla', typeof n === 'number' && n < 0 ? '1' : null);
      ponerTexto(b.querySelector('[data-n]'), texto);
      ponerAtributo(b, 'aria-label', a.nombre + (n === null ? '' : n < 0 ? ': no se pudo contar' : ': ' + texto) + (activo ? ' (marcado)' : ''));
      if (b.hasAttribute('title')) b.removeAttribute('title'); // : la ayuda va en el «?»
    });
    var ayuda = fila.querySelector('[data-ayuda-atajos]');
    var caja = document.getElementById(ID_AYUDA_ATAJOS);
    ponerAtributo(ayuda, 'aria-expanded', atajos.ayudaAbierta ? 'true' : 'false');
    if (caja) {
      ponerAtributo(caja, 'hidden', atajos.ayudaAbierta ? null : '');
      if (atajos.ayudaAbierta) pintarAyudaAtajos(caja, lista);
    }
  }

  // ──: las carpetas de cada persona, con su propia sesión ──

  /** JSON con las claves ordenadas: Chatwoot guarda `query` en jsonb, que no conserva el orden de las claves. */
  function canonico(x) {
    if (Array.isArray(x)) return '[' + x.map(canonico).join(',') + ']';
    if (x && typeof x === 'object') {
      return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + canonico(x[k]); }).join(',') + '}';
    }
    return JSON.stringify(x === undefined ? null : x);
  }

  /** Las carpetas que deberían existir: las listas visibles de una etiqueta o de varias condiciones. */
  function carpetasDeseadas() {
    return atajosVisibles()
      .filter(function (a) { return (a.tipo === 'etiqueta' || a.tipo === 'carpeta') && a.payload; })
      .map(function (a) {
        var query = { payload: a.payload };
        query[MARCA_CARPETA] = a.clave;
        return { clave: a.clave, nombre: a.nombre, query: query };
      });
  }

  /**
   * Qué hay que hacer para que las carpetas marcadas de esta persona sean las del negocio. Nunca toca una carpeta sin
   * la marca: si la persona ya tiene una con ese nombre, la usa para abrir la lista y no crea otra.
   */
  function planCarpetas(existentes, deseadas) {
    var nuestras = existentes.filter(function (c) { return c && c.query && typeof c.query[MARCA_CARPETA] === 'string'; });
    var ajenas = existentes.filter(function (c) { return nuestras.indexOf(c) < 0; });
    var plan = [];
    var claves = {};
    deseadas.forEach(function (d) {
      claves[d.clave] = true;
      var mias = nuestras
        .filter(function (c) { return c.query[MARCA_CARPETA] === d.clave; })
        .sort(function (a, b) { return Number(a.id) - Number(b.id); });
      if (!mias.length) {
        var suya = ajenas.filter(function (c) { return c && String(c.name) === d.nombre; })[0];
        if (suya) plan.push({ accion: 'usar', clave: d.clave, id: suya.id, nombre: d.nombre });
        else plan.push({ accion: 'crear', clave: d.clave, nombre: d.nombre, query: d.query });
        return;
      }
      var una = mias[0];
      if (String(una.name) !== d.nombre || canonico(una.query) !== canonico(d.query)) {
        plan.push({ accion: 'actualizar', clave: d.clave, id: una.id, nombre: d.nombre, query: d.query });
      } else {
        plan.push({ accion: 'usar', clave: d.clave, id: una.id, nombre: d.nombre });
      }
      mias.slice(1).forEach(function (c) { plan.push({ accion: 'quitar', clave: d.clave, id: c.id, nombre: String(c.name) }); });
    });
    nuestras.forEach(function (c) {
      if (!claves[c.query[MARCA_CARPETA]]) plan.push({ accion: 'quitar', clave: c.query[MARCA_CARPETA], id: c.id, nombre: String(c.name) });
    });
    return plan;
  }

  /** Un candado de 60 s en este navegador: dos pestañas abiertas no crean la misma carpeta dos veces. */
  function tomarCandado() {
    try {
      var ahora = Date.now();
      var hay = Number(window.localStorage.getItem(CANDADO_CARPETAS) || 0);
      if (hay > ahora) return false;
      window.localStorage.setItem(CANDADO_CARPETAS, String(ahora + 60000));
      return true;
    } catch (e) {
      return true;
    }
  }
  function soltarCandado() {
    try { window.localStorage.removeItem(CANDADO_CARPETAS); } catch (e) { /* nada */ }
  }

  function guardarIds(cuenta, lista) {
    carpetas.cuenta = cuenta;
    carpetas.ids = {};
    carpetas.porNombre = {};
    lista.forEach(function (c) {
      if (!c || !c.id) return;
      carpetas.porNombre[String(c.name)] = c.id;
      if (c.query && typeof c.query[MARCA_CARPETA] === 'string' && !carpetas.ids[c.query[MARCA_CARPETA]]) carpetas.ids[c.query[MARCA_CARPETA]] = c.id;
    });
    // Una lista sin carpeta nuestra se abre con una de la persona que se llame igual (p. ej. las de vistas-guardadas.sh).
    (general.atajos || []).forEach(function (a) {
      if (a.tipo !== 'espera' && !carpetas.ids[a.clave] && carpetas.porNombre[a.nombre]) carpetas.ids[a.clave] = carpetas.porNombre[a.nombre];
    });
  }

  /**
   * Lee las carpetas de quien mira (para abrir las listas) y, con `CRM_BANDEJA_CARPETAS` en `encendido`, deja las suyas
   * como dice el CRM; en `simular`, solo dice en la consola lo que haría. Como mucho cada 10 min, o cuando cambia lo que
   * eligió el negocio. Todo con la sesión de la persona: cada carpeta queda a su nombre (custom_filters_controller.rb).
   */
  function leerCarpetas() {
    var cuenta = cuentaDeLaRuta();
    if (!cuenta || !sesion() || detenido || carpetas.leyendo || !general.atajos || !filtros.etiquetas || !general.respondio) return;
    var modo = general.bandeja ? general.bandeja.carpetas : 'apagado';
    // los atajos ya no abren carpetas (filtran la lista): apagado, solo se leen si alguna lista las necesita.
    if (modo === 'apagado' && !general.atajos.some(function (a) { return a.cond.desconocida; })) return;
    var deseadas = carpetasDeseadas();
    var firma = cuenta + '|' + modo + '|' + canonico(deseadas);
    if (carpetas.firma === firma && Date.now() - carpetas.sincronizadoEn < CADA_MS_CARPETAS) return;
    carpetas.leyendo = true;
    var base = '/api/v1/accounts/' + cuenta + '/custom_filters';
    var terminar = function () {
      carpetas.leyendo = false;
      carpetas.firma = firma;
      carpetas.sincronizadoEn = Date.now();
      pintarAtajos();
    };
    chatwoot('GET', base + '?filter_type=conversation').then(function (lista) {
      var existentes = Array.isArray(lista) ? lista : [];
      guardarIds(cuenta, existentes);
      var plan = planCarpetas(existentes, deseadas).filter(function (p) { return p.accion !== 'usar'; });
      if (!plan.length || modo === 'apagado') return null;
      if (modo === 'simular') {
        try {
          console.info('[botones-ia] carpetas (simular, CRM_BANDEJA_CARPETAS=simular): ' + plan.map(function (p) { return p.accion + ' «' + p.nombre + '»'; }).join(', '));
        } catch (e) { /* nada */ }
        return null;
      }
      if (!tomarCandado()) return null;
      return plan.reduce(function (cadena, p) {
        return cadena.then(function () {
          if (p.accion === 'crear') return chatwoot('POST', base, { custom_filter: { name: p.nombre, filter_type: 'conversation', query: p.query } });
          if (p.accion === 'actualizar') return chatwoot('PATCH', base + '/' + p.id, { custom_filter: { name: p.nombre, query: p.query } });
          return chatwoot('DELETE', base + '/' + p.id);
        });
      }, Promise.resolve()).then(
        function () { soltarCandado(); return chatwoot('GET', base + '?filter_type=conversation'); },
        function (e) { soltarCandado(); throw e; }
      ).then(function (despues) {
        guardarIds(cuenta, Array.isArray(despues) ? despues : []);
        // El menú de Chatwoot guarda sus carpetas en el store: que las vuelva a leer (si no, una nueva no se abre bien).
        var st = storeDeLaApp();
        try { if (st) st.dispatch('customViews/get', 'conversation'); } catch (e) { /* nada */ }
      });
    }).then(terminar, function (e) {
      log('no se pudieron leer o poner las carpetas (' + e.message + ')');
      terminar();
    });
  }

  /** El $store de la app (Vuex de Chatwoot) o null. */
  function storeDeLaApp() {
    try {
      var app = document.querySelector('#app');
      var props = app && app.__vue_app__ && app.__vue_app__.config && app.__vue_app__.config.globalProperties;
      var st = props && props.$store;
      return st && typeof st.dispatch === 'function' ? st : null;
    } catch (e) {
      return null;
    }
  }

  function ordenActual() {
    var st = storeDeLaApp();
    var v = st && st.getters ? st.getters.getChatSortFilter : null;
    return typeof v === 'string' ? v : null;
  }

  function crearOrden() {
    var sel = document.createElement('select');
    sel.className = 'negocio-select negocio-select--compacto';
    sel.setAttribute('data-filtro', 'orden');
    sel.title = 'En qué orden se ve la lista: por la última actividad, por la hora de llegada o primero la que lleva más tiempo esperando respuesta.';
    ORDENES.forEach(function (o) {
      var op = document.createElement('option');
      op.value = o.valor;
      op.textContent = o.nombre;
      sel.appendChild(op);
    });
    sel.addEventListener('change', function () { ponerOrden(sel.value); });
    return sel;
  }

  /** Lo que hace «Ordenar por» del desplegable nativo, sin guardar uiSettings. */
  function ponerOrden(valor) {
    var ok = ORDENES.some(function (o) { return o.valor === valor; });
    var c = cabeceraDeLaLista();
    if (!ok) return;
    if (!c) { log('no encuentro ChatListHeader: no puedo cambiar el orden'); return; }
    var st = storeDeLaApp();
    if (st) st.dispatch('setChatSortFilter', valor);
    if (typeof c.emit === 'function') c.emit('basicFilterChange', valor, 'sort');
    else c.vnode.props.onBasicFilterChange(valor, 'sort');
  }

  function pintarOrden(caja) {
    var sel = caja.querySelector('[data-filtro="orden"]');
    if (!sel) return;
    ponerOrdenInicial();
    var v = ordenActual();
    var conocido = ORDENES.some(function (o) { return o.valor === v; });
    var valor = conocido ? v : 'last_activity_at_desc';
    if (sel.value !== valor) sel.value = valor;
    ponerAtributo(sel, 'data-otro', v && !conocido ? v : null); // un orden nativo que no está aquí (prioridad, no leídos)
  }

  /**
   * el orden que eligió el negocio en el CRM, una vez por carga de la página y solo si la lista sigue con el de
   * Chatwoot por defecto (si la persona eligió otro en «Ordenar por», se respeta). Después, cada una cambia el suyo.
   */
  function ponerOrdenInicial() {
    if (ordenInicial.puesto || !general.bandeja) return;
    var o = general.bandeja.orden;
    var actual = ordenActual();
    if (!o || !cabeceraDeLaLista() || actual === null) return;
    ordenInicial.puesto = true;
    if (o !== 'last_activity_at_desc' && actual === 'last_activity_at_desc' && ORDENES.some(function (x) { return x.valor === o; })) ponerOrden(o);
  }

  /** Oculta (solo a la vista) las actividades de temperatura de las cuentas de sistema. */
  function ocultarActividadTemperatura() {
    if (!conversacionActual()) return;
    var burbujas = document.querySelectorAll('[data-bubble-name="activity"] span[title]');
    for (var i = 0; i < burbujas.length; i++) {
      var texto = String(burbujas[i].getAttribute('title') || '').trim();
      if (!ACTIVIDAD_TEMPERATURA.test(texto)) continue;
      var fila = burbujas[i].closest('.message-bubble-container');
      if (fila && !fila.hasAttribute(ATR_ACTIVIDAD_OCULTA)) fila.setAttribute(ATR_ACTIVIDAD_OCULTA, '');
    }
  }

  /** El botón nativo del panel del contacto (SidepanelSwitch.vue) o null. */
  function botonFicha() {
    var icono = document.querySelector('button > span.i-ph-user-bold');
    return icono ? icono.parentElement : null;
  }

  /** La ficha abierta al abrir cada conversación, y su botón a la vista. */
  function asegurarPanelFicha() {
    var b = botonFicha();
    var c = conversacionActual();
    if (b) {
      ponerAtributo(b, ATR_BOTON_FICHA, '');
      // SidepanelSwitch.vue marca el botón con bg-n-alpha-2 cuando el panel está abierto.
      ponerAtributo(b, 'data-abierta', b.classList.contains('bg-n-alpha-2') ? '1' : null);
      ponerAtributo(b, 'aria-label', 'Ficha del cliente');
    }
    if (!c) { panelFicha.conversacion = null; return; }
    if (panelFicha.conversacion === c.clave || !b) return;
    if (!general.respondio && API_CRM) return; // : hasta saber qué eligió el negocio (o que el CRM no contestó)
    panelFicha.conversacion = c.clave; // una vez por conversación: si la asesora la cierra, se queda cerrada
    if ((window.innerWidth || 0) < 768) return;
    if (general.bandeja && general.bandeja.fichaAbierta === false) return; // : el negocio la quiere cerrada
    if (!b.classList.contains('bg-n-alpha-2')) b.click();
  }

  /**
   * los atajos, el «?» y «Mostrando: … · Quitar filtros». Todo se puede tocar (cursor de mano; nada de
   * `cursor: help` ni botones desactivados). Marcado = fondo azul suave, borde azul y ✓; con 0, el número tenue pero el
   * botón igual. Claro y oscuro: colores neutros con transparencia y, en `.dark` (la clase que pone Chatwoot en el tema
   * oscuro), los que dan contraste. A 1366 px la lista mide ~360 px: los botones se envuelven en filas compactas; en
   * pantallas angostas, un poco más chicos.
   */
  function cssBandeja() {
    var f = '#' + ID_ATAJOS;
    var r = '#' + ID_RESUMEN;
    var a = '#' + ID_AYUDA_ATAJOS;
    var oscuro = '.dark ';
    return (
      f + ' { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 0.375rem; padding: 0.375rem 0.75rem; font-size: 0.75rem; line-height: 1rem;' +
      ' border-bottom: 1px solid rgb(var(--border-weak, 234 234 234)); }\n' +
      f + '[hidden], ' + r + '[hidden], ' + a + '[hidden] { display: none !important; }\n' +
      f + ', ' + f + ' *, ' + r + ', ' + r + ' *, #' + ID_FILTROS + ', #' + ID_FILTROS + ' * { box-sizing: border-box; }\n' +
      f + ' [data-botones] { display: flex; flex-wrap: wrap; gap: 0.375rem; flex: 1 1 0; min-width: 0; }\n' +
      f + ' [data-botones] button { display: inline-flex; align-items: center; gap: 0.3125rem; min-height: 1.5rem; max-width: 100%; min-width: 0; padding: 0.125rem 0.1875rem 0.125rem 0.5rem; font-size: 0.71875rem;' +
      ' border-radius: 0.8125rem; border: 1px solid rgba(127, 127, 127, 0.35); background: transparent; color: inherit; font-family: inherit; line-height: 1.2;' +
      ' font-weight: 500; text-align: start; cursor: pointer; transition: background-color 0.12s, border-color 0.12s; }\n' +
      f + ' [data-botones] button:hover { background: rgba(127, 127, 127, 0.12); }\n' +
      f + ' [data-botones] button [data-nombre] { min-width: 0; overflow-wrap: anywhere; }\n' +
      f + ' [data-botones] button [data-n], ' + f + ' [data-botones] button [data-marca] { flex: none; }\n' +
      f + ' [data-botones] button [data-marca] { display: none; font-weight: 700; color: rgb(8, 109, 224); }\n' +
      f + ' [data-botones] button [data-marca]::before { content: "✓"; }\n' +
      f + ' [data-botones] button [data-n] { min-width: 1.25rem; height: 1.125rem; padding: 0 0.375rem; border-radius: 999em; background: rgba(127, 127, 127, 0.16);' +
      ' color: rgb(var(--slate-11, 96 100 108)); text-align: center; line-height: 1.125rem; }\n' +
      f + ' [data-botones] button[data-hay="1"] [data-n] { background: rgb(8, 109, 224); color: #ffffff; }\n' +
      f + ' [data-botones] button[data-cero="1"] [data-n] { opacity: 0.7; }\n' +
      f + ' [data-botones] button[data-falla="1"] [data-n] { display: none; }\n' +
      f + ' [data-botones] button[data-viejo="1"] [data-n] { opacity: 0.6; }\n' +
      f + ' [data-botones] button[data-activo="1"] { background: rgba(39, 129, 246, 0.16); border-color: rgb(39, 129, 246); font-weight: 600; padding-left: 0.5rem; }\n' +
      f + ' [data-botones] button[data-activo="1"] [data-marca] { display: inline; }\n' +
      f + ' button:focus-visible, ' + r + ' button:focus-visible { outline: 0.125rem solid rgb(39, 129, 246); outline-offset: 0.0625rem; }\n' +
      f + ' [data-ayuda-atajos] { flex: 0 0 auto; width: 1.375rem; height: 1.375rem; margin-top: 0.125rem; padding: 0; border-radius: 999em;' +
      ' border: 1px solid rgba(127, 127, 127, 0.35); background: transparent; color: rgb(var(--slate-11, 96 100 108)); font: inherit;' +
      ' font-size: 0.6875rem; font-weight: 700; line-height: 1.25rem; text-align: center; cursor: pointer; }\n' +
      f + ' [data-ayuda-atajos][aria-expanded="true"] { background: rgba(39, 129, 246, 0.16); border-color: rgb(39, 129, 246); }\n' +
      a + ' { flex: 1 0 100%; max-height: 45vh; overflow: auto; padding: 0.5rem 0.625rem; border-radius: 0.5rem; border: 1px solid rgba(127, 127, 127, 0.3);' +
      ' background: rgba(127, 127, 127, 0.06); }\n' +
      a + ' p { margin: 0 0 0.375rem; }\n' +
      a + ' dl { margin: 0.375rem 0 0; display: grid; grid-template-columns: minmax(0, max-content) minmax(0, 1fr); gap: 0.1875rem 0.625rem; }\n' +
      a + ' dt { font-weight: 600; }\n' +
      a + ' dd { margin: 0; color: rgb(var(--slate-11, 96 100 108)); }\n' +
      r + ' { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.625rem; padding: 0.3125rem 0.75rem; font-size: 0.75rem; line-height: 1rem;' +
      ' border-bottom: 1px solid rgb(var(--border-weak, 234 234 234)); background: rgba(39, 129, 246, 0.07); }\n' +
      r + ' [data-texto] { flex: 1 1 auto; min-width: 0; }\n' +
      r + ' [data-quitar-filtros] { flex: 0 0 auto; height: 1.5rem; padding: 0 0.625rem; border-radius: 999em; border: 1px solid rgb(39, 129, 246);' +
      ' background: transparent; color: rgb(8, 109, 224); font: inherit; font-weight: 600; cursor: pointer; }\n' +
      r + ' [data-quitar-filtros]:hover { background: rgba(39, 129, 246, 0.12); }\n' +
      // Tema oscuro de Chatwoot.
      oscuro + f + ' [data-botones] button { border-color: rgba(255, 255, 255, 0.2); }\n' +
      oscuro + f + ' [data-botones] button:hover { background: rgba(255, 255, 255, 0.08); }\n' +
      oscuro + f + ' [data-botones] button [data-n] { background: rgba(255, 255, 255, 0.12); color: rgb(205, 208, 214); }\n' +
      oscuro + f + ' [data-botones] button[data-hay="1"] [data-n] { background: rgb(39, 129, 246); color: #ffffff; }\n' +
      oscuro + f + ' [data-botones] button[data-activo="1"] { background: rgba(59, 130, 246, 0.28); border-color: rgb(96, 165, 250); }\n' +
      oscuro + f + ' [data-botones] button [data-marca] { color: rgb(147, 197, 253); }\n' +
      oscuro + f + ' [data-ayuda-atajos] { border-color: rgba(255, 255, 255, 0.25); color: rgb(205, 208, 214); }\n' +
      oscuro + a + ' { border-color: rgba(255, 255, 255, 0.18); background: rgba(255, 255, 255, 0.05); }\n' +
      oscuro + a + ' dd { color: rgb(170, 175, 185); }\n' +
      oscuro + r + ' { background: rgba(59, 130, 246, 0.14); }\n' +
      oscuro + r + ' [data-quitar-filtros] { border-color: rgb(96, 165, 250); color: rgb(147, 197, 253); }\n' +
      // Pantallas angostas: botones más chicos.
      '@media (max-width: 40em) { ' + f + ' { padding: 0.3125rem 0.5rem; gap: 0.25rem; } ' + f + ' [data-botones] { gap: 0.25rem; } ' +
      f + ' [data-botones] button { min-height: 1.5rem; padding: 0.125rem 0.1875rem 0.125rem 0.5rem; font-size: 0.7188rem; } ' + r + ' { padding: 0.25rem 0.5rem; } }\n' +
      // el canal de la línea: un punto del color de la red, la red (y API oficial o QR) y el nombre de la línea.
      '#' + ID_FILTROS + ' [data-canal] { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.375rem; min-width: 0; max-width: 100%;' +
      ' padding: 0.125rem 0.5rem; border-radius: 0.75rem; border: 1px solid rgba(127, 127, 127, 0.35); }\n' +
      '#' + ID_FILTROS + ' [data-canal] [data-icono] { flex: none; width: 0.625em; height: 0.625em; border-radius: 50%; background: rgb(127, 127, 127); }\n' +
      '#' + ID_FILTROS + ' [data-canal][data-icono-red="whatsapp"] [data-icono] { background: rgb(129, 179, 253); }\n' +
      '#' + ID_FILTROS + ' [data-canal][data-icono-red="instagram"] [data-icono] { background: linear-gradient(45deg, rgb(253, 186, 62), rgb(107, 131, 166), rgb(79, 102, 135)); }\n' +
      '#' + ID_FILTROS + ' [data-canal][data-icono-red="facebook"] [data-icono] { background: rgb(24, 119, 242); }\n' +
      '#' + ID_FILTROS + ' [data-canal] [data-red] { font-weight: 600; }\n' +
      '#' + ID_FILTROS + ' [data-canal] [data-nombre-linea] { min-width: 0; overflow-wrap: anywhere; color: rgb(var(--slate-11, 96 100 108)); }\n' +
      '#' + ID_FILTROS + ' [data-canal][hidden] { display: none !important; }\n' +
      oscuro + '#' + ID_FILTROS + ' [data-canal] { border-color: rgba(255, 255, 255, 0.2); }\n' +
      oscuro + '#' + ID_FILTROS + ' [data-canal] [data-nombre-linea] { color: rgb(170, 175, 185); }\n' +
      // una tarjeta que no cumple los filtros (p. ej. llegó por el websocket) no se ve.
      '[' + ATR_FUERA + '] { display: none !important; }\n' +
      // Fila 24: «La lleva la IA» y «Todos» sin cifra a la vista (sigue en el title).
      'li[data-negocio-propia] [data-chapa][data-sin-numero="1"] { display: none !important; }\n' +
      '[' + ATR_ACTIVIDAD_OCULTA + '] { display: none !important; }\n' +
      // Fila 25: el botón de la ficha, azul y con su nombre.
      'button[' + ATR_BOTON_FICHA + '] { width: auto !important; padding: 0 0.625rem !important; gap: 0.375rem; background: rgb(39, 129, 246) !important;' +
      ' color: #ffffff !important; box-shadow: 0 0.125rem 0.5rem rgba(39, 129, 246, 0.35); }\n' +
      'button[' + ATR_BOTON_FICHA + ']::after { content: "Ficha"; font-size: 0.75rem; font-weight: 600; }\n' +
      'button[' + ATR_BOTON_FICHA + '][data-abierta="1"] { background: rgba(39, 129, 246, 0.16) !important; color: rgb(8, 109, 224) !important; box-shadow: none; }\n'
    );
  }

  // ───────────────────────────── vigilancia ─────────────────────────────

  function asegurar() {
    if (detenido) return;
    asegurarEstilo();
    if (!sesion()) return;
    asegurarRol();
    asegurarChat();
    asegurarMenu();
    pintarLista();
    asegurarLeyenda();
    asegurarPestanas();
    asegurarAsignacion();
    ocultarActividadTemperatura();
    asegurarPanelFicha();
  }

  var pendiente = false;
  // Sin `attributes`: lo que este script escribe en atributos no lo vuelve a despertar (sin bucles).
  var observador = new MutationObserver(function () {
    if (pendiente || detenido) return;
    pendiente = true;
    raf(function () { pendiente = false; asegurar(); });
  });
  observador.observe(document.body, { childList: true, subtree: true, characterData: true });

  var visible = function () { return !document.visibilityState || document.visibilityState === 'visible'; };
  var relojGeneral = setInterval(function () { if (visible()) cargarGeneral(); }, CADA_MS_GENERAL);
  // Req. 05: con el panel «IA de WhatsApp» abierto, el estado de cada línea se vuelve a medir cada minuto.
  var relojLineas = setInterval(function () { if (visible() && !detenido && general.abierto && !general.trabajando) cargarLineas(); }, CADA_MS_LINEAS);
  // Auditoría del panel (baja): un cambio de estado de la conversación no toca el DOM de la tarjeta; se repinta cada 5 s.
  var relojLista = setInterval(function () { if (visible() && !detenido) pintarLista(); }, 5000);
  // 6. Pestañas y atajos: cada 30 s se mira qué número dejó de estar fresco (FRESCO_MS) y solo eso se vuelve a pedir.
  var relojPestanas = setInterval(function () {
    if (!visible() || detenido) return;
    programarNumeros();
  }, CADA_MS_PESTANAS);
  document.addEventListener('click', alPulsarNativa, true);
  document.addEventListener('click', alTomarElControl, true);
  // La etiqueta la puede cambiar otra persona o una macro: se vuelve a leer cada minuto y al volver a la pestaña.
  var releer = function () { if (visible() && !chat.trabajando && document.getElementById(ID_CHAT)) cargarChat(); };
  var relojChat = setInterval(releer, CADA_MS_CHAT);
  var alVolver = releer;
  window.addEventListener('focus', alVolver);

  window.__negocioBotonesIa = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página. */
    detener: function () {
      detenido = true;
      observador.disconnect();
      clearInterval(relojGeneral);
      clearInterval(relojLineas);
      clearInterval(relojLista);
      clearInterval(relojChat);
      clearInterval(relojPestanas);
      if (listaLinea.reloj) clearTimeout(listaLinea.reloj);
      if (xhrAbrirOriginal && XMLHttpRequest.prototype.open === xhrAbrir) XMLHttpRequest.prototype.open = xhrAbrirOriginal;
      if (xhrEnviarOriginal && XMLHttpRequest.prototype.send === xhrEnviar) XMLHttpRequest.prototype.send = xhrEnviarOriginal;
      document.removeEventListener('click', alPulsarNativa, true);
      document.removeEventListener('click', alTomarElControl, true);
      quitarPestanas();
      if (relojAviso) clearTimeout(relojAviso);
      var aviso = document.getElementById(ID_AVISO_CONTINUA);
      if (aviso) aviso.remove();
      if (relojAvisoBreve) clearTimeout(relojAvisoBreve);
      var breve = document.getElementById(ID_AVISO_BREVE);
      if (breve) breve.remove();
      Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_RESOLVER + ']'), function (b) { b.remove(); });
      Array.prototype.forEach.call(document.querySelectorAll('[' + ATR_ACTIVIDAD_OCULTA + '], [' + ATR_BOTON_FICHA + ']'), function (el) {
        el.removeAttribute(ATR_ACTIVIDAD_OCULTA);
        el.removeAttribute(ATR_BOTON_FICHA);
        el.removeAttribute('data-abierta');
      });
      window.removeEventListener('focus', alVolver);
    },
    sinRespuesta: sinRespuesta,
    esperaPersona: esperaPersona,
    laLlevaLaIa: laLlevaLaIa,
    planCarpetas: planCarpetas, // , para las pruebas
  };

  // los atajos de la última vez, para que la fila salga al instante (el CRM los confirma o cambia al contestar).
  (function () {
    var g = leerGuardado('localStorage', CLAVE_CATALOGO);
    if (g && !general.atajos) {
      general.atajos = leerAtajos(g.atajos);
      general.bandeja = leerBandeja(g.bandeja);
    }
  })();
  asegurar();
  cargarGeneral();
  cargarContinua();
})();
