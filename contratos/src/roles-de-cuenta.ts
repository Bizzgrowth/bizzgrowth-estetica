import {
  FabricaRol,
  MATRIZ_ROLES,
  MODULOS,
  PERMISO_GESTIONAR_CUENTA,
  PERMISOS_DE_SESION,
  esPermisoDePlataforma,
  esRolSoloLectura,
  type CodigoPermiso,
  type CodigoRolNegocio,
  type NombreRol,
} from './permisos';

/**
 * **Una cuenta, un rol**.
 *
 * Al crear o editar una cuenta se elige un solo rol de esta lista y nada más:
 * no hay casillas para sumar o quitar permisos ni roles. Cada rol dice, en
 * solo lectura, qué módulos y acciones trae; eso sale de `MATRIZ_ROLES` y de
 * las clases de plataforma (`RolOwner`, `RolAdmin`, `RolUsuario`), nunca de
 * una lista aparte.
 *
 * Por debajo siguen las dos piezas de siempre: el rol de plataforma
 * (`usuarios.rol`) y, para el equipo de un negocio (`user`), un rol de negocio
 * de la configuración (`usuario_roles`, uno solo desde la migración 091). Dirección y
 * Administración no llevan rol de negocio.
 *
 * El rol de negocio ADMIN se llama «Gestión del negocio»: no es la
 * Administración de la plataforma (crea, suspende y elimina usuarios en todas
 * los negocios), sino quien opera toda SU negocio (todos los módulos, borrar,
 * enviar campañas, exportar) y, desde la 147, también su equipo: crea,
 * suspende y elimina a las personas de su negocio y les da cualquier rol de la
 * negocio, nunca Dirección ni Administración. Los nombres de los roles de
 * negocio se copian en `roles.nombre` (091) y una prueba compara las dos.
 *
 * SISTEMA (integraciones, no es una persona) y ETIQUETAS (un permiso que ya
 * trae Gestión del negocio) son técnicos y no se ofrecen.
 */
export interface RolDeCuenta {
  /** Lo que se elige: `owner`, `admin` o el código del rol de negocio (con plataforma `user`). */
  codigo: 'owner' | 'admin' | CodigoRolNegocio;
  nombre: string;
  descripcion: string;
  plataforma: NombreRol;
  /** El rol de negocio que lleva; `null` en Dirección y Administración. */
  negocio: CodigoRolNegocio | null;
}

/** Los roles que se ofrecen, en el orden en que se muestran. */
export const ROLES_DE_CUENTA: readonly RolDeCuenta[] = [
  {
    codigo: 'owner',
    nombre: 'Dirección',
    descripcion: 'Todo el CRM en todos los negocios. Es la única que crea negocios y nombra Dirección, Administración, Gestión del negocio, Supervisión y Auditoría.',
    plataforma: 'owner',
    negocio: null,
  },
  {
    codigo: 'admin',
    nombre: 'Administración',
    descripcion: 'Todos los negocios: sus módulos y los usuarios del equipo (crear, suspender y eliminar). No exporta datos.',
    plataforma: 'admin',
    negocio: null,
  },
  {
    codigo: 'ADMIN',
    nombre: 'Gestión del negocio',
    descripcion: 'Toda su negocio: todos los módulos, borrar registros, enviar campañas y exportar datos. Crea, suspende y elimina a las personas de su negocio y les da cualquier rol del negocio.',
    plataforma: 'user',
    negocio: 'ADMIN',
  },
  {
    codigo: 'SUPERVISOR',
    nombre: 'Supervisión',
    descripcion: 'Coordina al equipo y a la IA: leads, agenda, campañas, pagos y configuración del pipeline.',
    plataforma: 'user',
    negocio: 'SUPERVISOR',
  },
  {
    codigo: 'ASESOR',
    nombre: 'Asesor comercial',
    descripcion: 'Atiende sus leads y clientes y agenda sus citas.',
    plataforma: 'user',
    negocio: 'ASESOR',
  },
  {
    codigo: 'PROFESIONAL',
    nombre: 'Profesional',
    descripcion: 'Su agenda, sus clientes y sus seguimientos. No ve precios.',
    plataforma: 'user',
    negocio: 'PROFESIONAL',
  },
  {
    codigo: 'AUXILIAR',
    nombre: 'Auxiliar de aplicaciones',
    descripcion: 'Acompaña al cliente, cotiza con precios, arma órdenes, hace el seguimiento y registra el inventario.',
    plataforma: 'user',
    negocio: 'AUXILIAR',
  },
  {
    codigo: 'RECEPCION',
    nombre: 'Recepción',
    descripcion: 'Confirma citas, completa los datos del cliente y recibe pagos. No ve precios.',
    plataforma: 'user',
    negocio: 'RECEPCION',
  },
  {
    codigo: 'AUDITORIA',
    nombre: 'Auditoría',
    descripcion: 'Solo consulta: ve clientes, leads, agenda, pagos, campañas, usuarios y la auditoría, y exporta datos. No cambia nada.',
    plataforma: 'user',
    negocio: 'AUDITORIA',
  },
  {
    codigo: 'IA',
    nombre: 'Inteligencia artificial',
    descripcion: 'Solo el módulo Inteligencia artificial: lo que sabe y dice la IA. Es la cuenta de soporte de ese módulo.',
    plataforma: 'user',
    negocio: 'IA',
  },
];

/**
 * Nombre y descripción de los roles de negocio técnicos que no se ofrecen. Se
 * copian en `roles` (091) como los demás; no aparecen al crear ni al editar.
 */
export const ROLES_TECNICOS: Readonly<Record<'SISTEMA' | 'ETIQUETAS', { nombre: string; descripcion: string }>> = {
  SISTEMA: { nombre: 'Cuenta de servicio', descripcion: 'Integraciones de la plataforma. No es una persona.' },
  ETIQUETAS: { nombre: 'Gestión de etiquetas', descripcion: 'Crea y elimina etiquetas de Chatwoot.' },
};

/**
 * Roles de negocio que dan poder administrativo: Gestión del negocio (todo
 * el CRM del negocio), Supervisión (el corte del agente), SISTEMA (opera sin
 * persona detrás) y Auditoría. Darlos
 * o quitarlos exige `usuario:otorgar-admin`.
 * Única lista: la usan el backend (`casos-roles.ts`, `poder-administrativo.ts`,
 * el alta) y el panel.
 */
export const ROLES_ADMINISTRATIVOS: readonly CodigoRolNegocio[] = ['ADMIN', 'SUPERVISOR', 'SISTEMA', 'AUDITORIA'];

export function esRolAdministrativo(codigo: string): boolean {
  return (ROLES_ADMINISTRATIVOS as readonly string[]).includes(codigo);
}

/** El rol de la lista con ese código, o `undefined` si no se ofrece. */
export function rolDeCuentaPorCodigo(codigo: unknown): RolDeCuenta | undefined {
  return ROLES_DE_CUENTA.find(rol => rol.codigo === codigo);
}

/**
 * El rol de una cuenta que ya existe: Dirección y Administración por su rol de
 * plataforma; el equipo, por su único rol de negocio. `null` si es del equipo
 * y no tiene exactamente uno de los que se ofrecen (sin rol, o uno técnico).
 */
export function rolDeCuentaDe(plataforma: NombreRol, rolesNegocio: readonly string[]): RolDeCuenta | null {
  if (plataforma !== 'user') return rolDeCuentaPorCodigo(plataforma) ?? null;
  if (rolesNegocio.length !== 1) return null;
  const rol = rolDeCuentaPorCodigo(rolesNegocio[0]);
  return rol && rol.plataforma === 'user' ? rol : null;
}

/**
 * Qué permiso exige asignar (o quitar) este rol, además del de Usuarios:
 * Dirección, `usuario:otorgar-owner`; Administración y los roles
 * administrativos, `usuario:otorgar-admin`; los demás, ninguno.
 */
export function permisoParaOtorgar(rol: RolDeCuenta): CodigoPermiso | null {
  if (rol.plataforma === 'owner') return 'usuario:otorgar-owner';
  if (rol.plataforma === 'admin') return 'usuario:otorgar-admin';
  if (rol.negocio && esRolAdministrativo(rol.negocio)) return 'usuario:otorgar-admin';
  return null;
}

/** ¿Es un rol que se ofrece al equipo de un negocio (`user`)? Ni Dirección, ni Administración, ni SISTEMA ni ETIQUETAS. */
export function esRolDelNegocio(codigoNegocio: string): boolean {
  return ROLES_DE_CUENTA.some(rol => rol.plataforma === 'user' && rol.negocio === codigoNegocio);
}

/**
 * ¿Puede esta sesión dar (o quitar) este rol? Lo que dice `permisoParaOtorgar`, y además: una persona
 * del equipo de un negocio con `usuario:gestionar-cuenta` (Gestión del negocio) da cualquier rol del negocio a
 * su equipo, también Gestión del negocio, Supervisión y Auditoría; nunca Dirección ni Administración. La misma
 * regla la aplican el backend (`casos-identidad.ts`, `casos-roles.ts`) y el panel (`roles-negocio.ts`).
 */
export function puedeOtorgarRol(rol: RolDeCuenta, puede: (permiso: CodigoPermiso) => boolean, deUnNegocio: boolean): boolean {
  const exige = permisoParaOtorgar(rol);
  if (exige === null || puede(exige)) return true;
  return deUnNegocio && rol.plataforma === 'user' && puede(PERMISO_GESTIONAR_CUENTA);
}

/**
 * Los permisos efectivos de una cuenta con este rol: los de su rol de
 * plataforma más los de su rol de negocio que cuentan (nunca uno de
 * plataforma). Es la misma regla que `permisosEfectivos` de la guardia, sobre
 * `MATRIZ_ROLES` en vez de la tabla; una prueba comprueba que coinciden.
 */
export function permisosDelRolDeCuenta(rol: RolDeCuenta): CodigoPermiso[] {
  const base = FabricaRol.desde(rol.plataforma).codigos();
  const negocio = rol.negocio
    ? (Object.keys(MATRIZ_ROLES[rol.negocio]) as CodigoPermiso[]).filter(codigo => !esPermisoDePlataforma(codigo))
    : [];
  return [...base, ...negocio.filter(codigo => !base.includes(codigo))];
}

/**
 * Las acciones que se muestran aparte de los módulos, con su nombre para el
 * panel: las reservadas (`ACCIONES_RESERVADAS`) y las de plataforma con efecto
 * visible. Los demás permisos que no abren un módulo no se muestran: los de la
 * sesión (todos los tienen) y `ajuste:cuenta`, que no tiene
 * pantalla.
 */
export const ACCIONES_DE_ROL: readonly { permiso: CodigoPermiso; nombre: string }[] = [
  { permiso: 'lead:eliminar', nombre: 'Borrar leads' },
  { permiso: 'cliente:eliminar', nombre: 'Borrar clientes' },
  { permiso: 'cliente:anonimizar', nombre: 'Anonimizar clientes que piden borrar sus datos' },
  { permiso: 'cita:eliminar', nombre: 'Borrar citas' },
  { permiso: 'campana:administrar', nombre: 'Preparar y aprobar campañas, plantillas de WhatsApp y cargas de base' },
  { permiso: 'campana:enviar', nombre: 'Poner en marcha el envío de campañas' },
  { permiso: 'promociones:administrar', nombre: 'Crear, editar, encender y borrar promociones' },
  { permiso: 'auditoria:accesos', nombre: 'Ver el historial de accesos' },
  { permiso: 'pipeline:administrar', nombre: 'Configurar los pipelines, sus etapas y disparadores' },
  { permiso: 'servicio:administrar', nombre: 'Crear, editar y borrar servicios, con sus precios' },
  { permiso: 'protocolo:configurar', nombre: 'Crear, editar, confirmar y borrar los protocolos de seguimiento' },
  // «Lo que agenda la IA» es una pestaña de la Agenda; sus dos permisos son acciones dentro de ella.
  { permiso: 'agenda-ia:ver', nombre: 'Ver lo que agenda la IA y decidir sus reservas' },
  { permiso: 'agenda-ia:administrar', nombre: 'Cambiar las reglas y los cupos de lo que agenda la IA' },
  { permiso: 'inventario:aprobar-ajustes', nombre: 'Aprobar ajustes y arqueos del inventario' },
  { permiso: 'usuario:crear', nombre: 'Crear usuarios' },
  { permiso: 'usuario:suspender', nombre: 'Suspender usuarios' },
  { permiso: 'usuario:eliminar', nombre: 'Eliminar usuarios' },
  { permiso: 'usuario:gestionar-cuenta', nombre: 'Crear, suspender y eliminar a las personas de su negocio' },
  { permiso: 'usuario:otorgar-admin', nombre: 'Nombrar Administración, Gestión del negocio, Supervisión y Auditoría' },
  { permiso: 'usuario:otorgar-owner', nombre: 'Nombrar Dirección' },
  { permiso: 'cuenta:crear', nombre: 'Crear negocios' },
  { permiso: 'cuenta:editar', nombre: 'Renombrar negocios' },
  { permiso: 'cuenta:archivar', nombre: 'Archivar negocios' },
  { permiso: 'cuenta:eliminar', nombre: 'Eliminar negocios' },
  { permiso: 'chatbot:pausar-plataforma', nombre: 'Apagar la IA en todos los negocios' },
  { permiso: 'ajuste:plataforma', nombre: 'Ajustes de toda la plataforma' },
];

/** Permisos que no abren un módulo y no se muestran (ver `ACCIONES_DE_ROL`). */
export const PERMISOS_SIN_MOSTRAR: readonly CodigoPermiso[] = [...PERMISOS_DE_SESION, 'ajuste:cuenta'];

/** ¿Este rol solo consulta? (`ROLES_SOLO_LECTURA`). */
export function rolDeCuentaSoloLectura(rol: RolDeCuenta): boolean {
  return rol.negocio !== null && esRolSoloLectura(rol.negocio);
}

/**
 * Lo que trae un rol, para mostrarlo en solo lectura: módulos en el orden del
 * menú, acciones aparte y si solo consulta (ve sus módulos sin cambiar nada).
 */
export function contenidoDelRol(rol: RolDeCuenta): { modulos: string[]; acciones: string[]; soloLectura: boolean } {
  const tiene = new Set(permisosDelRolDeCuenta(rol));
  const soloLectura = rolDeCuentaSoloLectura(rol);
  return {
    modulos: MODULOS.filter(modulo => tiene.has(modulo.permiso)).map(modulo => modulo.nombre),
    // Un rol de solo consulta no hace ninguna acción, aunque su módulo la tenga.
    acciones: soloLectura ? [] : ACCIONES_DE_ROL.filter(accion => tiene.has(accion.permiso)).map(accion => accion.nombre),
    soloLectura,
  };
}

