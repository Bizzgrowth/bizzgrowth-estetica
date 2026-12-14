import { PERMISOS_PIPELINE } from './pipeline-asesoras';

export const NOMBRES_ROL = ['owner', 'admin', 'user'] as const;
export type NombreRol = (typeof NOMBRES_ROL)[number];

/**
 * Catálogo de permisos.: **un
 * permiso por módulo**. Quien tiene el permiso de un módulo lo ve y lo usa
 * entero; sin él, el módulo no existe ni en el panel ni en la API (403). No hay
 * permisos por sección ni por campo. La migración 080 fundió en el permiso de
 * cada módulo las acciones que tenían permiso propio (crear, editar, validar,
 * emitir, aprobar…) y retiró los que no usaba nada.
 *
 * Además de los de módulo (`MODULOS`, abajo) solo quedan:
 * - los de sesión (`PERMISOS_DE_SESION`);
 * - los de plataforma, que solo da el rol de plataforma (`PERMISOS_DE_PLATAFORMA`);
 * - las acciones reservadas, la excepción escrita a la regla (`ACCIONES_RESERVADAS`).
 */
export const PERMISOS = [
  'perfil:leer',
  'perfil:editar',
  'cuenta:leer',
  'cuenta:crear',
  'cuenta:editar',
  'cuenta:archivar',
  'cuenta:eliminar',
  'usuario:leer',
  'usuario:crear',
  'usuario:suspender',
  'usuario:eliminar',
  'usuario:otorgar-admin',
  'usuario:otorgar-owner',
  'usuario:gestionar-cuenta',
  'cliente:leer',
  'cliente:eliminar',
  'cliente:anonimizar',
  'lead:leer',
  'lead:eliminar',
  'cita:leer',
  'cita:eliminar',
  'servicio:leer',
  'servicio:administrar',
  'conversacion:leer',
  'chatbot:pausar-plataforma',
  'ajuste:cuenta',
  'ajuste:plataforma',
  'auditoria:leer',
  'auditoria:accesos',
  'pago:leer',
  'orden:leer',
  'routing:leer',
  'protocolo:leer',
  'protocolo:configurar',
  'campana:leer',
  'campana:enviar',
  'campana:administrar',
  'panel:ejecutivo',
  ...PERMISOS_PIPELINE,
  'agenda-ia:ver',
  'agenda-ia:administrar',
  'documento:leer',
  'documento:administrar',
  'etiqueta:administrar',
  'ia:gestionar',
  'exportar:gestionar',
  'promociones:ver',
  'promociones:administrar',
  'conexiones:administrar',
  'inventario:gestionar',
  'inventario:aprobar-ajustes',
] as const;

export type CodigoPermiso = (typeof PERMISOS)[number];

/** El único permiso del módulo «Inteligencia artificial» (migración 074). */
export const PERMISO_IA_GESTIONAR = 'ia:gestionar' as const satisfies CodigoPermiso;

/**
 * (migración 1): la acción reservada de «Usuarios» con la que Gestión del negocio (rol de negocio
 * ADMIN) crea, suspende, reactiva y elimina a las personas de SU negocio y les da cualquier rol del negocio. No es
 * `usuario:crear`/`usuario:suspender`/`usuario:eliminar`, que son de plataforma (operan en todos los negocios) y ningún
 * rol de negocio puede recibir (carta, NOVENO). Su ámbito es la cuenta de quien lo usa: el caso de uso lo
 * acota con `soloSuEquipo` y nunca deja crear ni nombrar Dirección ni Administración (`poder-administrativo.ts`).
 */
export const PERMISO_GESTIONAR_CUENTA = 'usuario:gestionar-cuenta' as const satisfies CodigoPermiso;

/** El único permiso del módulo «Exportar datos» (migración 077). */
export const PERMISO_EXPORTAR = 'exportar:gestionar' as const satisfies CodigoPermiso;

/**
 * El único permiso del módulo «Conexiones» (migración 140): WhatsApp (las líneas de Chatwoot y agregar números de
 * la API oficial), Facebook e Instagram (la conexión, la IA en los mensajes directos, las respuestas a comentarios y su
 * registro) y los demás conectores. Sustituye a `redes:administrar` (125), que la 140 retira: quien lo tenía lo conserva
 * con este.
 */
export const PERMISO_CONEXIONES = 'conexiones:administrar' as const satisfies CodigoPermiso;

/** Un módulo: su nombre (el del menú y el de Usuarios), su pantalla y el único permiso que lo abre. */
export interface Modulo {
  nombre: string;
  /**
   * La pantalla del panel. Vacía si el módulo no tiene pantalla en el panel:
   * la bandeja vive en Chatwoot y Voz, por ahora, solo existe en la API.
   */
  ruta: string;
  permiso: CodigoPermiso;
}

/**
 * Los módulos, en el orden del menú, con el permiso que abre cada uno. Ese
 * mismo permiso lo exigen su entrada del menú, su ruta del panel y toda su API.
 * Usuarios lo usa para decir qué módulos da cada rol; la entrada al panel, para
 * llevar a cada persona a su módulo; las pruebas, para comprobar la matriz.
 *
 * El Inicio no es un módulo: es la portada de la sesión, y cada bloque sale del
 * módulo al que pertenece.
 */
export const MODULOS: readonly Modulo[] = [
  { nombre: 'Dirección', ruta: '/panel/ejecutivo', permiso: 'panel:ejecutivo' },
  { nombre: 'Documentos y vencimientos', ruta: '/panel/documentos', permiso: 'documento:leer' },
  // 166: productos con registro, de uso controlado e insumos, por bodega y lote. Aprobar ajustes es su acción reservada.
  { nombre: 'Inventario', ruta: '/panel/inventario', permiso: 'inventario:gestionar' },
  { nombre: 'Leads', ruta: '/panel/leads', permiso: 'lead:leer' },
  { nombre: 'Pipeline', ruta: '/panel/pipeline-asesoras', permiso: 'pipeline:leer' },
  { nombre: 'Campañas', ruta: '/panel/campanas', permiso: 'campana:leer' },
  { nombre: 'Promociones', ruta: '/panel/promociones', permiso: 'promociones:ver' },
  { nombre: 'Clientes', ruta: '/panel/clientes', permiso: 'cliente:leer' },
  // un solo módulo «Agenda» con sus pestañas «Citas», «Lo que agenda la IA» y «Horario de los
  // profesionales». «Agenda de la IA» y «Reglas de la agenda de la IA» dejan de ser módulos: son acciones dentro de este
  // (`ACCIONES_RESERVADAS`), con los mismos roles que antes. `/panel/agenda-ia` y `/panel/agenda-ia/reglas` redirigen.
  { nombre: 'Agenda y confirmaciones', ruta: '/panel/agenda', permiso: 'cita:leer' },
  { nombre: 'Seguimiento', ruta: '/panel/seguimiento', permiso: 'protocolo:leer' },
  { nombre: 'Bandeja de Chatwoot', ruta: '', permiso: 'conversacion:leer' },
  { nombre: 'Pagos', ruta: '/panel/pagos', permiso: 'pago:leer' },
  { nombre: 'Órdenes', ruta: '/panel/ordenes', permiso: 'orden:leer' },
  { nombre: 'Inteligencia artificial', ruta: '/panel/ia', permiso: 'ia:gestionar' },
  // Sin pantalla propia: con este permiso se editan las reglas de temperatura (Leads › Por temperatura) y quién hace
  // cada servicio (la ficha del servicio). `/panel/routing` lleva a Servicios.
  { nombre: 'Reglas de temperatura y profesionales', ruta: '', permiso: 'routing:leer' },
  { nombre: 'Configuración documental', ruta: '/panel/documentos/configuracion', permiso: 'documento:administrar' },
  // «Catálogo y precios» ya no es un módulo: crear, editar, borrar y los precios viven en «Servicios».
  { nombre: 'Servicios', ruta: '/panel/servicios', permiso: 'servicio:leer' },
  { nombre: 'Usuarios', ruta: '/panel/usuarios', permiso: 'usuario:leer' },
  { nombre: 'Etiquetas de Chatwoot', ruta: '/panel/etiquetas', permiso: 'etiqueta:administrar' },
  // WhatsApp, Facebook, Instagram y los demás conectores. Absorbe «Instagram y Facebook»,
  // que pasa a `/panel/conexiones/instagram-facebook`; `/panel/redes-sociales` redirige ahí.
  { nombre: 'Conexiones', ruta: '/panel/conexiones', permiso: 'conexiones:administrar' },
  { nombre: 'Cuentas', ruta: '/panel/cuentas', permiso: 'cuenta:leer' },
  { nombre: 'Auditoría', ruta: '/panel/auditoria', permiso: 'auditoria:leer' },
  { nombre: 'Exportar datos', ruta: '/panel/exportar', permiso: 'exportar:gestionar' },
];

/**
 * **La excepción escrita a «un permiso por módulo»** (único lugar del código que
 * la define; la migración 080 la repite en su cabecera). Son acciones dentro de
 * un módulo que no van con su permiso, porque el negocio las reservó:
 *
 * - Borrar leads, clientes y citas: solo la administración (el rol de negocio ADMIN y la plataforma).
 * Campañas (migración 111). Ver el módulo
 *   (`campana:leer`) es de quien lo consulta: Gestión, Supervisión, Asesor
 *   comercial y Auditoría (las dos últimas, sin cambiar nada). Dentro, dos
 *   acciones reservadas con los mismos roles hoy (Gestión y Supervisión), pero
 *   separadas porque no pesan igual:
 *   · `campana:administrar`: escribir y preparar campañas, aprobarlas o
 *     devolverlas (nunca la propia: lo comprueba el caso de uso), pausar un
 *     envío, las plantillas de WhatsApp (crear, mandar a revisión de Meta,
 *     sincronizar, importar y retirar), la lista «ya gestionado», levantar
 *     bajas y cargar una base a Chatwoot (ponerla en marcha, pausarla,
 *     reanudarla y cancelarla: no le escribe a nadie);
 *   · `campana:enviar`: poner en marcha el envío por WhatsApp de una campaña
 *     aprobada y reanudarlo. Hasta la 111 era solo de ADMIN («las plantillas
 * solo las puede enviar el administrador», el equipo);
 * el equipo la dio también a Supervisión. Volver a
 *     «solo Gestión» es quitar una fila (vuelta atrás de la 111).
 *
 * Crear, editar, encender y apagar promociones: el módulo
 *   es uno solo, «Promociones» (lo confirmó el equipo); verlo va con
 *   `promociones:ver` y administrarlo, con `promociones:administrar`, que
 *   tienen la administración (ADMIN y la plataforma) y, desde la 102
 * (decisión del coordinador), también Supervisión. Lo que se
 *   escribe ahí va al asistente de WhatsApp.
 * Ver el historial de accesos: la pestaña
 *   «Accesos» de Auditoría (inicios de sesión del CRM y de Chatwoot, con IP,
 *   equipo y dispositivo, y las acciones delicadas con su contexto). Solo
 *   Dirección y Administración (la plataforma) y el rol AUDITORÍA, que solo
 *   consulta; Supervisión ve Auditoría pero no los accesos.
 *
 * Configurar los pipelines: crear, editar, ocultar y
 *   eliminar pipelines, sus etapas y sus disparadores, sus equipos y las
 *   reglas por etiqueta. Era el módulo aparte «Configuración del pipeline»
 *   (`/panel/equipos`); el equipo pidió un solo módulo, «Pipeline»
 *   («no veo la razón de irme a otro módulo para crear un pipeline»). Verlo y
 *   mover va con `pipeline:leer`; configurarlo, con `pipeline:administrar`,
 *   que siguen teniendo los mismos roles (ADMIN y SUPERVISOR, y la
 *   plataforma). Mismo patrón que Promociones.
 * Administrar los servicios: crear, editar y
 *   borrar servicios, sus precios (el de referencia y los que van por
 *   cantidad, rango o zona, con su vigencia, historial e importación) y si el
 *   asistente puede decir el precio. Era el módulo aparte «Catálogo y precios»
 *   (`/panel/catalogo-precios`); el equipo pidió un solo módulo,
 *   «Servicios» («no tiene sentido verlos en uno y crearlos en uno, y
 *   verlos en otro sin poder modificar o crear o borrar»). Ver el catálogo, la
 *   ficha, lo que sabe el asistente y quién atiende cada uno va con
 *   `servicio:leer`; administrar, con `servicio:administrar`, que
 *   siguen teniendo los mismos roles (ADMIN y AUXILIAR, y la plataforma). Los
 * precios solo los ve quien administra ( y la matriz de roles
 *   «Precios internos»). Mismo patrón que Pipeline y Promociones.
 * Administrar el ciclo del cliente (migración 122):
 *   editar los protocolos de «Seguimiento» (pasos, días, guía, foto y a quién
 *   se escala), confirmarlos en nombre del negocio. Ver el módulo, completar y escalar tareas
 *   sigue con `protocolo:leer`. Solo ADMIN (Gestión del negocio) y la
 * plataforma: las cifras de un protocolo son una decisión negocio. Hasta
 *   la 122, editar un protocolo pedía `protocolo:leer`.
 *
 * Gestionar el equipo de su negocio (migración 147): crear, suspender, reactivar y eliminar a
 *   las personas de su propia negocio y darles cualquier rol del negocio (`usuario:gestionar-cuenta`). Ver el
 * módulo y cambiar el nombre sigue con `usuario:leer`. Solo ADMIN (Gestión del negocio): el equipo,
 *   «con que les dejemos la cuenta con los permisos necesarios, ellos podrán crear o borrar». No da Dirección ni
 *   Administración, no toca a la plataforma ni a otros negocios y no deja el negocio sin Gestión activa.
 *
 * Lo que agenda la IA: «Agenda de la IA» (`agenda-ia:ver`: ver sus reglas y cupos y decidir sus
 *   reservas) y «Reglas de la agenda de la IA» (`agenda-ia:administrar`: interruptor, cupo, horario, bloqueos y reglas por
 *   servicio) eran dos módulos con su entrada en el menú; el equipo pidió UN módulo «Agenda» («no entiendo por
 *   qué hay tantas agendas»). Pasan a ser la pestaña «Lo que agenda la IA» de la Agenda. Los dos códigos se quedan
 *   como acciones dentro del módulo, con exactamente los mismos roles (ver la pestaña: Gestión, Supervisión, Asesor
 *   comercial, Recepción y Auditoría, que solo consulta; cambiar sus reglas: Gestión), para no cambiar el acceso de
 *   ninguna cuenta sin una lista aprobada. Sin la acción, la pestaña no aparece y su API responde 403.
 *
 * - Aprobar ajustes del inventario (166): sumar o restar existencias a mano y aprobar el ajuste de un arqueo
 *   (`inventario:aprobar-ajustes`). Registrar entradas, salidas, traslados y contar en un arqueo va con el permiso del
 *   módulo (`inventario:gestionar`); cambiar lo que dice el sistema sin un movimiento físico, solo con esta acción.
 *   Solo ADMIN (Gestión del negocio) y la plataforma.
 *
 * - Anonimizar un cliente (183): cuando pide que se borren sus datos y tiene pagos u órdenes que se conservan, se
 *   reemplazan sus datos personales por valores anónimos y se borra lo comercial (`cliente:anonimizar`). Es
 *   irreversible. Solo ADMIN (Gestión del negocio) y Dirección (owner): está en `SOLO_OWNER`, así que Administración
 *   no la tiene por su rol de plataforma.
 *
 * La clave es la acción; el valor, el módulo en el que vive (sin el permiso del
 * módulo la acción tampoco sirve: la pantalla no existe).
 */
export const ACCIONES_RESERVADAS: Readonly<Partial<Record<CodigoPermiso, CodigoPermiso>>> = {
  'lead:eliminar': 'lead:leer',
  'cliente:eliminar': 'cliente:leer',
  'cliente:anonimizar': 'cliente:leer',
  'cita:eliminar': 'cita:leer',
  'campana:enviar': 'campana:leer',
  'campana:administrar': 'campana:leer',
  'promociones:administrar': 'promociones:ver',
  'auditoria:accesos': 'auditoria:leer',
  'pipeline:administrar': 'pipeline:leer',
  'servicio:administrar': 'servicio:leer',
  'protocolo:configurar': 'protocolo:leer',
  'usuario:gestionar-cuenta': 'usuario:leer',
  'agenda-ia:ver': 'cita:leer',
  'agenda-ia:administrar': 'cita:leer',
  'inventario:aprobar-ajustes': 'inventario:gestionar',
};

/**
 * Permisos de plataforma: solo los da el rol de plataforma (`usuarios.rol`),
 * NUNCA un rol de negocio de la configuración.
 *
 * La guardia une el rol de plataforma con los roles de negocio. El rol
 * de negocio ADMIN recibió en `004_rbac.sql` el catálogo entero, así que sin
 * esta lista una persona del equipo de un negocio con ADMIN borraba otras
 * cuentas. Entra aquí todo permiso
 * cuyo efecto cruza la frontera de la cuenta o toca la plataforma entera, tal
 * como está escrito hoy el código que lo usa:
 *
 * - `cuenta:*`: `GET /cuentas` lista todos los negocios y las demás rutas
 *   operan cualquier cuenta por su id.
 * - `usuario:crear`, `usuario:suspender`, `usuario:eliminar`: con ellos se
 *   gestiona a cualquier persona de cualquier negocio. Gestión del negocio
 *   gestiona solo a su equipo con otro permiso, `usuario:gestionar-cuenta`
 * que es de negocio.
 * - `usuario:otorgar-*`: nombrar administradores y dueños.
 * - `chatbot:pausar-plataforma`: el corte del agente en todos los negocios.
 * - `ajuste:plataforma`: los ajustes globales.
 * - `ajuste:cuenta` (080): los ajustes de la cuenta son de quien prepara el
 *   entorno, no del negocio. La única pantalla de `ajuste:cuenta` es el interruptor del envío a Meta en
 * «Dirección › Conexiones»: lo cambian Dirección y Administración.
 *
 * Se consulta en un solo sitio (`backend/src/nucleo/guardia.ts`): la guardia,
 * `/sesion/yo` y los chequeos internos usan la misma función.
 */
export const PERMISOS_DE_PLATAFORMA = [
  'cuenta:leer',
  'cuenta:crear',
  'cuenta:editar',
  'cuenta:archivar',
  'cuenta:eliminar',
  'usuario:crear',
  'usuario:suspender',
  'usuario:eliminar',
  'usuario:otorgar-admin',
  'usuario:otorgar-owner',
  'chatbot:pausar-plataforma',
  'ajuste:plataforma',
  'ajuste:cuenta',
] as const satisfies readonly CodigoPermiso[];

/** ¿Este permiso solo lo puede dar el rol de plataforma? */
export function esPermisoDePlataforma(codigo: string): boolean {
  return (PERMISOS_DE_PLATAFORMA as readonly string[]).includes(codigo);
}

/**
 * Lo mínimo para tener sesión: ver y editar el propio perfil (nombre, foto,
 * contraseña y segundo factor) y la portada (Inicio). Entrar, refrescar y
 * cerrar la sesión son rutas públicas y no piden permiso.
 */
export const PERMISOS_DE_SESION = ['perfil:leer', 'perfil:editar'] as const satisfies readonly CodigoPermiso[];

/** Los roles de negocio, como están en `roles.codigo`. */
export const ROLES_NEGOCIO = ['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'SISTEMA', 'ETIQUETAS', 'IA'] as const;
export type CodigoRolNegocio = (typeof ROLES_NEGOCIO)[number];

/**
 * Ámbito de un permiso en un rol: «propios» lo acota a lo asignado a la persona. Clientes, leads, citas y
 * conversaciones: los suyos (`alcance-clientes.ts`). Documentos: los vencimientos de las categorías de su rol y
 * aquellos de los que es responsable; con «todos», todos los de la cuenta y confirmar cualquiera.
 */
export type AmbitoPermiso = 'todos' | 'propios';

/**
 * La matriz rol de negocio × módulo. Las fuentes de cada fila están en la
 * cabecera de la 080: la configuración/47/48/51/53/107 y
 * las decisiones del equipo. La 092 la alinea con el
 * la configuración: lo que añade está en `AJUSTES_MATRIZ_092`con su línea
 * del anexo. La 092 copia esa lista y las pruebas comparan: la matriz de la 080
 * es esta sin los ajustes, y la base tras la 092 es esta.
 */
export const MATRIZ_ROLES: Readonly<Record<CodigoRolNegocio, Readonly<Partial<Record<CodigoPermiso, AmbitoPermiso>>>>> = {
  ADMIN: {
    'panel:ejecutivo': 'todos',
    'documento:leer': 'todos',
    'documento:administrar': 'todos',
    'lead:leer': 'todos',
    'lead:eliminar': 'todos',
    'pipeline:leer': 'todos',
    'pipeline:administrar': 'todos',
    'campana:leer': 'todos',
    'campana:enviar': 'todos',
    'campana:administrar': 'todos',
    'cliente:leer': 'todos',
    'cliente:eliminar': 'todos',
    'cliente:anonimizar': 'todos',
    'cita:leer': 'todos',
    'cita:eliminar': 'todos',
    'agenda-ia:ver': 'todos',
    'agenda-ia:administrar': 'todos',
    'protocolo:leer': 'todos',
    'protocolo:configurar': 'todos',
    'conversacion:leer': 'todos',
    'pago:leer': 'todos',
    'orden:leer': 'todos',
    'ia:gestionar': 'todos',
    'routing:leer': 'todos',
    'servicio:leer': 'todos',
    'servicio:administrar': 'todos',
    'usuario:leer': 'todos',
    'usuario:gestionar-cuenta': 'todos',
    'etiqueta:administrar': 'todos',
    'auditoria:leer': 'todos',
    'exportar:gestionar': 'todos',
    'promociones:ver': 'todos',
    'promociones:administrar': 'todos',
    'conexiones:administrar': 'todos',
    'inventario:gestionar': 'todos',
    'inventario:aprobar-ajustes': 'todos',
  },
  SUPERVISOR: {
    'panel:ejecutivo': 'todos',
    'documento:leer': 'propios',
    'lead:leer': 'todos',
    'pipeline:leer': 'todos',
    'pipeline:administrar': 'todos',
    'campana:leer': 'todos',
    'campana:enviar': 'todos',
    'campana:administrar': 'todos',
    'cliente:leer': 'todos',
    'cita:leer': 'todos',
    'agenda-ia:ver': 'todos',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'todos',
    'pago:leer': 'todos',
    'ia:gestionar': 'todos',
    'routing:leer': 'todos',
    'servicio:leer': 'todos',
    'auditoria:leer': 'todos',
    'promociones:ver': 'todos',
    'promociones:administrar': 'todos',
  },
  ASESOR: {
    'documento:leer': 'propios',
    'lead:leer': 'propios',
    'pipeline:leer': 'todos',
    'campana:leer': 'todos',
    'cliente:leer': 'propios',
    'cita:leer': 'propios',
    'agenda-ia:ver': 'todos',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'propios',
    'servicio:leer': 'todos',
    'promociones:ver': 'todos',
  },
  PROFESIONAL: {
    'documento:leer': 'propios',
    'cliente:leer': 'propios',
    'cita:leer': 'propios',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'propios',
    'servicio:leer': 'todos',
  },
  AUXILIAR: {
    'documento:leer': 'propios',
    'cliente:leer': 'propios',
    'cita:leer': 'todos',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'propios',
    'orden:leer': 'todos',
    'servicio:leer': 'todos',
    'servicio:administrar': 'todos',
    'inventario:gestionar': 'todos',
  },
  RECEPCION: {
    'documento:leer': 'propios',
    'cliente:leer': 'todos',
    'cita:leer': 'todos',
    'agenda-ia:ver': 'todos',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'propios',
    'pago:leer': 'todos',
    'servicio:leer': 'todos',
    'promociones:ver': 'todos',
  },
  AUDITORIA: {
    'panel:ejecutivo': 'todos',
    'documento:leer': 'todos',
    'lead:leer': 'todos',
    'pipeline:leer': 'todos',
    'campana:leer': 'todos',
    'cliente:leer': 'todos',
    'cita:leer': 'todos',
    'agenda-ia:ver': 'todos',
    'protocolo:leer': 'todos',
    'conversacion:leer': 'todos',
    'pago:leer': 'todos',
    'usuario:leer': 'todos',
    'auditoria:leer': 'todos',
    'auditoria:accesos': 'todos',
    'exportar:gestionar': 'todos',
    'promociones:ver': 'todos',
  },
  SISTEMA: {
    'lead:leer': 'todos',
    'cliente:leer': 'todos',
    'cita:leer': 'todos',
    'conversacion:leer': 'todos',
    'servicio:leer': 'todos',
  },
  ETIQUETAS: {
    'etiqueta:administrar': 'todos',
  },
  IA: {
    'ia:gestionar': 'todos',
  },
};

/** Un permiso que la 092 da a un rol para alinearlo la configuración. */
export interface AjusteMatriz {
  rol: CodigoRolNegocio;
  permiso: CodigoPermiso;
  ambito: AmbitoPermiso;
  /** La celda de la configuración (fila y lo que dice) que lo pide. */
  fuente: string;
}

/**
 * Lo que la 092 da para alinear la matriz la configuración (el
 * responsable: «ajusta cada fila a lo que dice el anexo»). Ya está
 * dentro de `MATRIZ_ROLES`; esta lista lo deja a la vista con su fuente, la
 * copia la 092 y las pruebas la usan para reconstruir la matriz de la 080.
 *
 * No se da, aunque una celda lo nombre:
 * - Órdenes a SUPERVISOR («R», fila 7), PROFESIONAL («R parcial», fila 7) y
 *   AUDITORÍA («R», fila 7): el módulo muestra los valores, y la fila 9
 * («Precios internos») se los niega.: el profesional elige ítems sin
 *   ver valores.
 * - Pagos y Voz a ASESOR (filas 8 y 13, «R parcial»): los quitó la decisión 2
 * del equipo (cabecera de la 080), que se respeta.
 * - Administrar los servicios con sus precios (antes el módulo «Catálogo
 * y precios»;, acción reservada de «Servicios») de AUXILIAR
 *   se queda aunque la fila 9 diga «—»: la
 * fila 7 del mismo anexo le da «C/U de valores» y la decisión 3 del
 * mantuvo los precios que ya veía.
 *
 * Las celdas «R parcial» de Pagos y Voz se dan con ámbito «todos»: esos
 * módulos no acotan a lo propio.
 */
export const AJUSTES_MATRIZ_092: readonly AjusteMatriz[] = [
  { rol: 'ASESOR', permiso: 'documento:leer', ambito: 'propios', fuente: 'fila 10 «Documental/índice»: R (búsqueda operativa)' },
  { rol: 'AUDITORIA', permiso: 'cliente:leer', ambito: 'todos', fuente: 'fila 1 «Clientes»: R' },
  { rol: 'AUDITORIA', permiso: 'lead:leer', ambito: 'todos', fuente: 'fila 2 «Leads»: R' },
  { rol: 'AUDITORIA', permiso: 'pipeline:leer', ambito: 'todos', fuente: 'fila 2 «Leads»: R' },
  { rol: 'AUDITORIA', permiso: 'conversacion:leer', ambito: 'todos', fuente: 'fila 3 «Conversaciones»: R' },
  { rol: 'AUDITORIA', permiso: 'cita:leer', ambito: 'todos', fuente: 'fila 4 «Agenda/citas»: R' },
  { rol: 'AUDITORIA', permiso: 'agenda-ia:ver', ambito: 'todos', fuente: 'fila 4 «Agenda/citas»: R' },
  { rol: 'AUDITORIA', permiso: 'protocolo:leer', ambito: 'todos', fuente: 'filas 5 y 6 «Protocolos/seguimiento» y «Post-servicio»: R' },
  { rol: 'AUDITORIA', permiso: 'pago:leer', ambito: 'todos', fuente: 'fila 8 «Pagos/anticipos»: R' },
  { rol: 'AUDITORIA', permiso: 'documento:leer', ambito: 'todos', fuente: 'fila 10 «Documental/índice»: R' },
  { rol: 'AUDITORIA', permiso: 'campana:leer', ambito: 'todos', fuente: 'fila 11 «Campañas»: R' },
  { rol: 'AUDITORIA', permiso: 'usuario:leer', ambito: 'todos', fuente: 'fila 14 «Usuarios/roles»: R' },
];

/**
 * Lo que da la 099 (módulo «Promociones»). Ya está dentro de `MATRIZ_ROLES`; esta lista lo deja a la vista,
 * la copia la 099 y las pruebas la usan para reconstruir la matriz de la 080 y de la 092 (que no la tenían).
 * Ven las promociones quienes hablan con clientes o coordinan (ADMIN, SUPERVISOR, ASESOR, RECEPCIÓN) y AUDITORÍA, que
 * solo consulta. Administrarlas es una acción reservada (`ACCIONES_RESERVADAS`): en la 099, solo ADMIN (la 102 la da también a SUPERVISOR: `AJUSTES_PROMOCIONES_102`).
 */
export const AJUSTES_PROMOCIONES_099: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'promociones:ver', ambito: 'todos', fuente: 'Promociones: la administración ve el módulo' },
  { rol: 'ADMIN', permiso: 'promociones:administrar', ambito: 'todos', fuente: 'Promociones: solo la administración las crea, edita, enciende y apaga' },
  { rol: 'SUPERVISOR', permiso: 'promociones:ver', ambito: 'todos', fuente: 'Promociones: coordina al equipo y al agente' },
  { rol: 'ASESOR', permiso: 'promociones:ver', ambito: 'todos', fuente: 'Promociones: habla con los clientes' },
  { rol: 'RECEPCION', permiso: 'promociones:ver', ambito: 'todos', fuente: 'Promociones: habla con los clientes' },
  { rol: 'AUDITORIA', permiso: 'promociones:ver', ambito: 'todos', fuente: 'Promociones: solo consulta' },
];

/** Los permisos que crea la 099 (no existían en la 080 ni en la 092). */
export const PERMISOS_099: readonly CodigoPermiso[] = ['promociones:ver', 'promociones:administrar'];

/**
 * Lo que da la 101 (TRAZABILIDAD). Ya está dentro de `MATRIZ_ROLES`; la 101 la copia y las
 * pruebas la comparan. La plataforma (Dirección y Administración) lo tiene por código (`RolAdmin`, `RolOwner`).
 */
export const AJUSTES_ACCESOS_101: readonly AjusteMatriz[] = [
  { rol: 'AUDITORIA', permiso: 'auditoria:accesos', ambito: 'todos', fuente: 'Accesos: Auditoría consulta el historial de accesos (solo lectura)' },
];

/** Los permisos que crea la 101 (no existían antes). */
export const PERMISOS_101: readonly CodigoPermiso[] = ['auditoria:accesos'];

/**
 * Lo que da la 102 (decisión del coordinador): Supervisión también crea, edita, enciende y apaga
 * Promociones. Ya está dentro de `MATRIZ_ROLES`; la 102 la copia y las pruebas la comparan.
 */
export const AJUSTES_PROMOCIONES_102: readonly AjusteMatriz[] = [
  { rol: 'SUPERVISOR', permiso: 'promociones:administrar', ambito: 'todos', fuente: 'Promociones: Supervisión coordina al equipo y al agente; también las administra (decisión del coordinador)' },
];

/**
 * Lo que da la 111 (: «los permisos necesarios según el rol» en
 * campañas, plantillas, carga de base, promociones y bajas). Ya está dentro de `MATRIZ_ROLES`; la 111 la copia y las
 * pruebas la comparan. Promociones no cambia (099 y 102 ya daban lo pedido).
 *
 * - Asesor comercial ve Campañas, sin cambiar nada: qué se mandó, a quién (en cifras), cómo va y sus plantillas, para
 *   saber a qué responde la persona que le escribe. Ámbito «todos» como su Pipeline (que ya ve todos los leads): el
 *   módulo no tiene «lo suyo». No escribe porque ninguna ruta que escribe pide `campana:leer`.
 * - Supervisión administra el módulo (`campana:administrar`) y pone en marcha el envío (`campana:enviar`).
 * - Gestión del negocio, `campana:administrar` (lo que antes hacía con `campana:leer`).
 */
export const AJUSTES_CAMPANAS_111: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'campana:administrar', ambito: 'todos', fuente: 'Campañas: Gestión del negocio lo hace todo' },
  { rol: 'SUPERVISOR', permiso: 'campana:administrar', ambito: 'todos', fuente: 'Campañas: Supervisión escribe, prepara, aprueba (no lo suyo), plantillas, bajas y carga de base' },
  { rol: 'SUPERVISOR', permiso: 'campana:enviar', ambito: 'todos', fuente: 'Campañas: Supervisión pone en marcha y reanuda el envío (el equipo)' },
  { rol: 'ASESOR', permiso: 'campana:leer', ambito: 'todos', fuente: 'Campañas: el asesor comercial las consulta, sin cambiar nada' },
];

/** Los permisos que crea la 111 (no existían antes). */
export const PERMISOS_111: readonly CodigoPermiso[] = ['campana:administrar'];

/**
 * Lo que da la 122 (ciclo del cliente, M5): la acción reservada `protocolo:configurar` del módulo
 * «Seguimiento» (editar y confirmar protocolos). Ya está dentro de `MATRIZ_ROLES`; la 122 la
 * copia y las pruebas la comparan. Solo Gestión del negocio: las cifras de un protocolo las decide el negocio.
 */
export const AJUSTES_PROTOCOLOS_122: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'protocolo:configurar', ambito: 'todos', fuente: 'Seguimiento: Gestión del negocio edita y confirma los protocolos' },
];

/** Los permisos que crea la 122 (no existían antes). */
export const PERMISOS_122: readonly CodigoPermiso[] = ['protocolo:configurar'];

/**
 * Lo que da la 140 (módulo «Conexiones»). Ya está dentro de `MATRIZ_ROLES`; la 140 la copia y las
 * pruebas la comparan. Lo ven Dirección y Administración (la plataforma, por código) y Gestión del negocio: conectar un
 * número o una página habla en nombre del negocio. La 140 retira `redes:administrar` (125, «Instagram y Facebook»):
 * lo tenía solo ADMIN y pasa a este permiso, así que nadie pierde nada; lo nuevo para ADMIN es la parte de WhatsApp.
 * Darlo también a Supervisión es añadir una fila (punto para el equipo).
 */
export const AJUSTES_CONEXIONES_140: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'conexiones:administrar', ambito: 'todos', fuente: 'Conexiones: Gestión del negocio conecta WhatsApp, Facebook e Instagram' },
];

/** Los permisos que crea la 140 (no existían antes). La 140 retira `redes:administrar` (`PERMISOS_RETIRADOS_140`). */
export const PERMISOS_140: readonly CodigoPermiso[] = ['conexiones:administrar'];

/** Los permisos que retira la 140: ya no están en `PERMISOS`; quien los tenía recibe `conexiones:administrar`. */
export const PERMISOS_RETIRADOS_140: readonly string[] = ['redes:administrar'];

/**
 * Lo que da la 147 (producción: el negocio no podía crear ni borrar usuarios con sus cuentas). Ya
 * está dentro de `MATRIZ_ROLES`; la 147 la copia y las pruebas la comparan. Solo Gestión del negocio: los demás roles
 * no cambian (Supervisión ni siquiera ve «Usuarios»).
 */
export const AJUSTES_USUARIOS_147: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'usuario:gestionar-cuenta', ambito: 'todos', fuente: 'Usuarios: Gestión del negocio crea, suspende y elimina a las personas de su negocio' },
];

/** Los permisos que crea la 147 (no existían antes). */
export const PERMISOS_147: readonly CodigoPermiso[] = ['usuario:gestionar-cuenta'];

/**
 * Lo que da la 166 (módulo «Inventario»). Ya está dentro de `MATRIZ_ROLES`; la 166 la copia y las pruebas la comparan.
 * Solo Gestión del negocio: un módulo nuevo no cambia el acceso de ninguna otra cuenta sin una lista aprobada. Darlo a
 * quien maneja las bodegas (por ejemplo AUXILIAR) es añadir una fila con el permiso del módulo; aprobar ajustes sigue
 * siendo de Gestión.
 */
export const AJUSTES_INVENTARIO_166: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'inventario:gestionar', ambito: 'todos', fuente: 'Inventario: Gestión del negocio registra entradas, salidas, traslados y arqueos' },
  { rol: 'ADMIN', permiso: 'inventario:aprobar-ajustes', ambito: 'todos', fuente: 'Inventario: Gestión del negocio aprueba los ajustes y los arqueos' },
];

/**
 * Lo que da la 182: Inventario también a Auxiliar de aplicaciones, que maneja las bodegas y los consultorios (registrar
 * entradas, salidas y traslados, crear productos y bodegas, contar en un arqueo). Aprobar ajustes y arqueos
 * (`inventario:aprobar-ajustes`) sigue solo en Gestión del negocio y en la plataforma. Ya está dentro de `MATRIZ_ROLES`;
 * la 182 la copia y las pruebas la comparan.
 */
export const AJUSTES_INVENTARIO_182: readonly AjusteMatriz[] = [
  { rol: 'AUXILIAR', permiso: 'inventario:gestionar', ambito: 'todos', fuente: 'Inventario: Auxiliar de aplicaciones registra los movimientos de las bodegas y los consultorios' },
];

/** Los permisos que crea la 166 (no existían antes). */
export const PERMISOS_166: readonly CodigoPermiso[] = ['inventario:gestionar', 'inventario:aprobar-ajustes'];

/**
 * Lo que da la 183 («Anonimizar cliente»). Ya está dentro de `MATRIZ_ROLES`; la 183 la copia y las pruebas la comparan.
 * Solo Gestión del negocio; Dirección la tiene por código (owner). Administración no (`SOLO_OWNER`).
 */
export const AJUSTES_CLIENTES_183: readonly AjusteMatriz[] = [
  { rol: 'ADMIN', permiso: 'cliente:anonimizar', ambito: 'todos', fuente: 'Clientes: Gestión del negocio anonimiza a quien pide que se borren sus datos' },
];

/** Los permisos que crea la 183 (no existían antes). */
export const PERMISOS_183: readonly CodigoPermiso[] = ['cliente:anonimizar'];

/**
 * Roles de solo lectura: la configuración le da a AUDITORÍA solo «R».
 * Con un permiso por módulo, leer un módulo es también poder cambiarlo; para
 * estos roles la guardia rechaza con 403 todo método que escribe (POST, PUT,
 * PATCH, DELETE) salvo los de la propia sesión (perfil, contraseña, segundo
 * factor) y las rutas marcadas con `@SoloLee()` (un POST que solo consulta). El
 * panel esconde lo que escribe con `SesionService.puedeEscribir`.
 */
export const ROLES_SOLO_LECTURA: readonly CodigoRolNegocio[] = ['AUDITORIA'];

export function esRolSoloLectura(codigo: string): boolean {
  return (ROLES_SOLO_LECTURA as readonly string[]).includes(codigo);
}

/** Los métodos HTTP que escriben. */
export const METODOS_QUE_ESCRIBEN: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

/** Lo que solo tiene owner: crear, archivar y borrar negocios, nombrar administradores, la plataforma entera, exportar datos (077) y anonimizar clientes (183). */
const SOLO_OWNER: readonly CodigoPermiso[] = [
  'cuenta:crear',
  'cuenta:archivar',
  'cuenta:eliminar',
  'usuario:otorgar-admin',
  'usuario:otorgar-owner',
  'chatbot:pausar-plataforma',
  'ajuste:plataforma',
  'exportar:gestionar',
  'cliente:anonimizar',
];

/** Rol de plataforma. Cada nivel reutiliza los permisos del anterior por herencia. */
export abstract class Rol {
  abstract readonly nombre: NombreRol;
  puede(permiso: CodigoPermiso): boolean {
    return this.codigos().includes(permiso);
  }
  abstract codigos(): CodigoPermiso[];
}

/** Una cuenta del equipo (`user`): solo la sesión; todo módulo llega por sus roles de negocio (079). */
export class RolUsuario extends Rol {
  readonly nombre: NombreRol = 'user';
  codigos(): CodigoPermiso[] {
    return [...PERMISOS_DE_SESION];
  }
}

/** La plataforma admin: todos los módulos, las acciones reservadas y administrar usuarios; no lo que es solo de owner. */
export class RolAdmin extends RolUsuario {
  override readonly nombre: NombreRol = 'admin';
  override codigos(): CodigoPermiso[] {
    return PERMISOS.filter(codigo => !SOLO_OWNER.includes(codigo));
  }
}

/** La plataforma owner: el catálogo entero. */
export class RolOwner extends RolAdmin {
  override readonly nombre: NombreRol = 'owner';
  override codigos(): CodigoPermiso[] {
    return [...PERMISOS];
  }
}

export class FabricaRol {
  static desde(nombre: NombreRol): Rol {
    if (nombre === 'owner') return new RolOwner();
    if (nombre === 'admin') return new RolAdmin();
    return new RolUsuario();
  }
}

export function esNombreRol(valor: unknown): valor is NombreRol {
  return typeof valor === 'string' && (NOMBRES_ROL as readonly string[]).includes(valor);
}
