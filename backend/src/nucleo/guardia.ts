import { inicioDiaEnZona } from './zona';
import { randomUUID } from 'crypto';
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  FabricaRol,
  METODOS_QUE_ESCRIBEN,
  PERMISOS,
  PERMISOS_DE_SESION,
  ROLES_SOLO_LECTURA,
  esPermisoDePlataforma,
  politicaMfaVigente,
  type CodigoPermiso,
  type NombreRol,
  type Rol,
} from '../comun/contratos';
import { Auditor } from './auditor';
import { BaseDatos } from './base-datos';
import type { Contexto } from './contexto';
import { EXIGE_MFA, PERMISO, PERMISOS_ACEPTADOS, PUBLICO, SIN_CUENTA, SOLO_LEE } from './decoradores';
import {
  ErrorContrasenaPorCambiar,
  ErrorMfaRequerida,
  ErrorNoAutenticado,
  ErrorNoEncontrado,
  ErrorProhibido,
  ErrorReglaNegocio,
  ErrorValidacion,
} from './errores-http';
import { avisoVariableMulticuenta, permisoApagadoEnInstalacion } from './instalacion';
import { Tokens } from './tokens';

interface FilaUsuario {
  id: string;
  nombre_completo: string;
  email: string;
  rol: NombreRol;
  cuenta_id: string | null;
  estado: string;
  debe_cambiar_contrasena: boolean;
  /** La sesión del token sigue abierta (no se cerró, no se revocó por reúso, no venció). */
  sesion_viva: boolean;
}

interface PeticionGuardia {
  header(nombre: string): string | undefined;
  method: string;
  solicitudId?: string;
  contexto?: Contexto;
}

@Injectable()
export class GuardiaAcceso implements CanActivate {
  /**
   * `CRM_MFA_OBLIGATORIA` y `CRM_MFA_OBLIGATORIA_DESDE`,
   * leídas una vez al arrancar, como el resto de variables (cambiarlas exige
   * reiniciar la API). La fecha se compara en cada petición: llegado el día, la
   * MFA se exige sola, sin reiniciar nada.
   */
  private readonly mfaObligatoria: ReglaMfaObligatoria;

  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: Tokens,
    private readonly db: BaseDatos,
  ) {
    this.mfaObligatoria = reglaMfaObligatoria(process.env);
    const valor = (process.env[VARIABLE_MFA_OBLIGATORIA] ?? '').trim().toLowerCase();
    if (valor !== '' && valor !== 'encendido' && valor !== 'apagado') {
      console.warn(`${VARIABLE_MFA_OBLIGATORIA}=«${valor}» no se entiende: la MFA obligatoria queda apagada (solo «encendido» la enciende).`);
    }
    const desde = (process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] ?? '').trim();
    if (desde !== '' && this.mfaObligatoria.desde === null) {
      console.warn(`${VARIABLE_MFA_OBLIGATORIA_DESDE}=«${desde}» no es una fecha AAAA-MM-DD válida: no se programa la MFA obligatoria.`);
    }
    const avisoMulticuenta = avisoVariableMulticuenta(process.env);
    if (avisoMulticuenta) console.warn(avisoMulticuenta);
  }

  async canActivate(contextoHttp: ExecutionContext): Promise<boolean> {
    const publico = this.reflector.getAllAndOverride<boolean>(PUBLICO, [contextoHttp.getHandler(), contextoHttp.getClass()]);
    if (publico) return true;
    const peticion = contextoHttp.switchToHttp().getRequest<PeticionGuardia>();
    const encabezado = peticion.header('authorization') ?? '';
    const token = encabezado.startsWith('Bearer ') ? encabezado.slice('Bearer '.length) : '';
    if (!token) throw new ErrorNoAutenticado();
    const carga = this.tokens.leerAcceso(token);
    if (carga.sid !== undefined && !ES_UUID.test(carga.sid)) throw new ErrorNoAutenticado();
    // Un token con sesión (`sid`) sirve mientras esa sesión siga viva: cerrar la sesión o el reúso de un refresh ya
    // usado (casos-identidad.ts) lo invalidan antes de que venza. Sin `sid` (emitido antes), hasta que vence.
    const consulta = await this.db.query<FilaUsuario>(
      `SELECT id, nombre_completo, email, rol, cuenta_id, estado, debe_cambiar_contrasena,
              ($2::uuid IS NULL OR EXISTS (
                SELECT 1 FROM sesiones s
                 WHERE s.familia_id = $2::uuid AND s.usuario_id = usuarios.id
                   AND NOT s.revocada AND s.rotada_en IS NULL AND s.expira_en > now()
              )) AS sesion_viva
         FROM usuarios WHERE id = $1`,
      [carga.sub, carga.sid ?? null],
    );
    const usuario = consulta.rows[0];
    if (!usuario || usuario.estado !== 'activo' || usuario.rol !== carga.rol) {
      throw new ErrorNoAutenticado('El usuario no está activo.');
    }
    if (usuario.sesion_viva === false) throw new ErrorNoAutenticado('La sesión se cerró. Vuelve a entrar.');
    const objetivos = [contextoHttp.getHandler(), contextoHttp.getClass()];
    const unico = this.reflector.getAllAndOverride<CodigoPermiso | undefined>(PERMISO, objetivos);
    const aceptados = this.reflector.getAllAndOverride<readonly CodigoPermiso[] | undefined>(PERMISOS_ACEPTADOS, objetivos) ?? (unico ? [unico] : []);
    if (!aceptados.length) throw new ErrorProhibido();
    // Las funciones que alcanzan a otras instituciones no existen en una
    // instalación de una sola: 404 para cualquier rol, también los de
    // plataforma (`instalacion.ts`).
    if (aceptados.every(codigo => permisoApagadoEnInstalacion(codigo))) {
      await this.registrarRechazo(usuario, peticion, aceptados[0]!, 'no_existe_en_instalacion');
      throw new ErrorNoEncontrado('Esta función no existe en esta instalación.');
    }
    const rol = FabricaRol.desde(usuario.rol);
    // El acceso es la unión del rol de plataforma y de los roles de negocio
    // de la configuración, salvo los permisos de plataforma, que solo da el rol
    // de plataforma. La regla vive en `puedeEfectivo`, la misma que usan
    // `/sesion/yo` y los chequeos internos. Si la ruta acepta varios, vale el
    // primero que la persona tenga.
    let permiso: CodigoPermiso | undefined;
    for (const codigo of aceptados) {
      if (await puedeEfectivo(this.db, { actor: { id: usuario.id }, rol }, codigo)) {
        permiso = codigo;
        break;
      }
    }
    if (!permiso) {
      const dePlataforma = aceptados.find(codigo => esPermisoDePlataforma(codigo));
      if (dePlataforma) await this.registrarRechazo(usuario, peticion, dePlataforma, 'sin_permiso_de_plataforma');
      throw new ErrorProhibido();
    }
    // un rol de solo lectura (AUDITORÍA «R») ve sus
    // módulos y no cambia nada. Una sola regla para todos: ningún método que
    // escribe, salvo los de su propia sesión y los POST marcados `@SoloLee()`.
    if (
      METODOS_QUE_ESCRIBEN.includes(peticion.method.toUpperCase()) &&
      !(PERMISOS_DE_SESION as readonly string[]).includes(permiso) &&
      this.reflector.getAllAndOverride<boolean>(SOLO_LEE, objetivos) !== true &&
      (await esDeSoloLectura(this.db, usuario.id))
    ) {
      throw new ErrorProhibido('Tu rol es de solo consulta: puedes ver, pero no cambiar nada.');
    }
    // La contraseña la puso otra persona (al crear la cuenta): hasta cambiarla, solo su perfil (ver y cambiar la
    // contraseña, y activar el código de seguridad si se lo exigen). Lo demás, 403 `contrasena_por_cambiar`.
    if (usuario.debe_cambiar_contrasena === true && !(PERMISOS_DE_SESION as readonly string[]).includes(permiso)) {
      throw new ErrorContrasenaPorCambiar();
    }
    // quien tiene el código de seguridad
    // obligatorio ya (piso del servidor o política del panel) y no lo tiene
    // activo solo usa su perfil y el enrolamiento.
    if (
      (!PERMISOS_SIN_MFA.includes(permiso) || this.reflector.getAllAndOverride<boolean>(EXIGE_MFA, objetivos) === true) &&
      mfaExigidaAhora(await situacionMfa(this.db, usuario.id, usuario.rol), this.mfaObligatoria)
    ) {
      throw new ErrorMfaRequerida();
    }
    const sinCuenta = this.reflector.getAllAndOverride<boolean>(SIN_CUENTA, [contextoHttp.getHandler(), contextoHttp.getClass()]);
    const cuentaId = await this.cuenta(usuario, peticion, peticion.header('x-cuenta-id'), !sinCuenta, permiso, peticion.method);
    peticion.contexto = {
      solicitudId: peticion.solicitudId ?? randomUUID(),
      actor: {
        id: usuario.id,
        rol: usuario.rol,
        cuentaId: usuario.cuenta_id,
        email: usuario.email,
        nombreCompleto: usuario.nombre_completo,
        estado: usuario.estado,
      },
      cuentaId,
      rol,
    };
    return true;
  }

  /**
   * Deja en la auditoría los intentos de alcanzar lo que no es de la propia
   * institución: una función de plataforma sin el rol, una función que no
   * existe en esta instalación o los datos de otra cuenta. Queda en la cuenta
   * de la persona, para que su institución lo vea. Si el registro falla, la
   * respuesta sigue siendo la misma negativa.
   */
  private async registrarRechazo(
    usuario: FilaUsuario,
    peticion: PeticionGuardia,
    permiso: CodigoPermiso,
    motivo: 'no_existe_en_instalacion' | 'sin_permiso_de_plataforma' | 'otra_cuenta',
  ): Promise<void> {
    try {
      await new Auditor(this.db).registrar({
        cuentaId: usuario.cuenta_id,
        actorId: usuario.id,
        accion: 'acceso_rechazado',
        recurso: 'permiso',
        recursoId: null,
        solicitudId: ES_UUID.test(peticion.solicitudId ?? '') ? peticion.solicitudId! : randomUUID(),
        despues: { permiso, motivo, metodo: peticion.method },
      });
    } catch (error) {
      console.warn(`No se pudo registrar el acceso rechazado: ${String(error)}`);
    }
  }

  private async cuenta(
    usuario: FilaUsuario,
    peticion: PeticionGuardia,
    encabezado: string | undefined,
    requerida: boolean,
    permiso: CodigoPermiso,
    metodo: string,
  ): Promise<string | null> {
    let cuentaId: string | null;
    if (usuario.rol === 'user') {
      if (!usuario.cuenta_id) throw new ErrorProhibido('Tu usuario no pertenece a ningún negocio. Habla con quien administra los usuarios.');
      if (encabezado && encabezado !== usuario.cuenta_id) {
        await this.registrarRechazo(usuario, peticion, permiso, 'otra_cuenta');
        throw new ErrorProhibido('No puedes trabajar en otro negocio.');
      }
      cuentaId = usuario.cuenta_id;
    } else if (!requerida) {
      cuentaId = encabezado ?? null;
    } else if (!encabezado) {
      throw new ErrorValidacion('Elige un negocio.', [{ campo: 'cuenta', mensaje: 'Elige un negocio.' }]);
    } else {
      cuentaId = encabezado;
    }
    if (!cuentaId) return null;
    const consulta = await this.db.query<{ estado: string }>(`SELECT estado FROM cuentas WHERE id = $1`, [cuentaId]);
    const cuenta = consulta.rows[0];
    if (!cuenta) throw new ErrorNoEncontrado('No encontramos ese negocio.');
    if (cuenta.estado === 'archivada' && usuario.rol === 'user') {
      throw new ErrorReglaNegocio('Este negocio está archivada: no se puede usar. Habla con quien administra la plataforma.');
    }
    const editaCuenta = permiso === 'cuenta:editar' || permiso === 'cuenta:archivar';
    if (cuenta.estado === 'archivada' && metodo !== 'GET' && !editaCuenta) {
      throw new ErrorReglaNegocio('Este negocio está archivada: solo se puede consultar.');
    }
    return cuentaId;
  }
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Permiso que nadie tiene en esta instalación: una función que alcanza a otras
 * instituciones con la instalación en modo de una sola (`instalacion.ts`).
 */
function permisoApagado(codigo: string): boolean {
  return permisoApagadoEnInstalacion(codigo);
}

/** Lo mínimo que hace falta para leer roles: `BaseDatos`, o PGlite en pruebas. */
type Consultable = Pick<BaseDatos, 'query'>;

/**
 * ¿Tiene esta persona un rol de solo lectura (`ROLES_SOLO_LECTURA`)? Lo
 * usan la guardia (niega lo que escribe) y `/sesion/yo` (el panel lo esconde).
 */
export async function esDeSoloLectura(db: Consultable, usuarioId: string): Promise<boolean> {
  const consulta = await db.query<{ existe: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
       WHERE ur.usuario_id = $1 AND r.codigo = ANY($2::text[])
     ) AS existe`,
    [usuarioId, ROLES_SOLO_LECTURA],
  );
  return consulta.rows[0]?.existe === true;
}

// ─────────────────────────────────────────────

/** Interruptor que hace cumplir la MFA obligatoria en la guardia. */
export const VARIABLE_MFA_OBLIGATORIA = 'CRM_MFA_OBLIGATORIA';

/**
 * fecha `AAAA-MM-DD` desde la que se exige sola, a las 00:00 de
 * zona del negocio de ese día. Es el «un solo cambio» para encenderla:
 * poner la fecha en el `.env` desde ya. Mientras no llega, el panel avisa a
 * quien la tiene obligatoria y aún no la activó (`EstadoMfa.exigidaDesde`).
 */
export const VARIABLE_MFA_OBLIGATORIA_DESDE = 'CRM_MFA_OBLIGATORIA_DESDE';

/** Lo que se leyó del entorno al arrancar. */
export interface ReglaMfaObligatoria {
  /** `CRM_MFA_OBLIGATORIA=encendido`: exigida ya, sin fecha. */
  encendida: boolean;
  /** `CRM_MFA_OBLIGATORIA_DESDE` válida: el día (AAAA-MM-DD) y su instante (00:00 en la zona del negocio). */
  desde: { dia: string; instante: Date } | null;
}

/** `AAAA-MM-DD` de un día que existe → su 00:00 en la zona del negocio; cualquier otra cosa → null. */
export function fechaMfaObligatoria(valor: string | undefined): { dia: string; instante: Date } | null {
  const dia = (valor ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null;
  const instante = inicioDiaEnZona(dia);
  // `new Date` acepta el 31-feb y lo pasa a marzo: se exige que el día vuelva igual.
  if (Number.isNaN(instante.getTime()) || new Date(`${dia}T12:00:00Z`).toISOString().slice(0, 10) !== dia) return null;
  return { dia, instante };
}

export function reglaMfaObligatoria(entorno: NodeJS.ProcessEnv = process.env): ReglaMfaObligatoria {
  return {
    encendida: (entorno[VARIABLE_MFA_OBLIGATORIA] ?? '').trim().toLowerCase() === 'encendido',
    desde: fechaMfaObligatoria(entorno[VARIABLE_MFA_OBLIGATORIA_DESDE]),
  };
}

/** ¿Se exige en este instante? `encendido`, o la fecha ya llegó. */
export function mfaObligatoriaVigente(regla: ReglaMfaObligatoria, ahora: Date = new Date()): boolean {
  return regla.encendida || (regla.desde !== null && ahora.getTime() >= regla.desde.instante.getTime());
}

/**
 * Solo `encendido` la enciende ya; vacío, `apagado` o cualquier otro valor, no.
 * Con `CRM_MFA_OBLIGATORIA_DESDE`, además, se enciende sola ese día.
 * Apagada (por defecto) todo sigue como antes de: la MFA solo se pide al
 * entrar a quien ya la tiene activa.
 */
export function mfaObligatoriaEncendida(entorno: NodeJS.ProcessEnv = process.env, ahora: Date = new Date()): boolean {
  return mfaObligatoriaVigente(reglaMfaObligatoria(entorno), ahora);
}

/**
 * Permisos de las rutas que siguen abiertas sin MFA: el perfil propio y el
 * enrolamiento. Son exactamente `/sesion/yo`, `/sesion/perfil`, `/perfil`,
 * `/perfil/contrasena` y `/mfa/*` (controladores.ts); el login, el segundo
 * paso, el refresco y el cierre de sesión son públicos y no pasan por aquí.
 */
export const PERMISOS_SIN_MFA: readonly CodigoPermiso[] = ['perfil:leer', 'perfil:editar'];

/**
 * owner y admin manejan el interruptor del agente en toda la plataforma: entran en el piso del servidor (cuando quien
 * opera el servidor lo pone) y pueden cortar el agente sin código mientras no les rija.
 */
export function rolPlataformaExigeMfa(rol: NombreRol): boolean {
  return rol === 'owner' || rol === 'admin';
}

/**
 * ¿Esta persona tiene la MFA obligatoria y todavía no la tiene activa?
 *
 * Obligatoria: rol de plataforma owner o admin, o un rol de negocio con
 * `roles.exige_mfa` (ADMIN, SUPERVISOR y AUDITORIA en el esquema).
 * Una MFA `pendiente` (QR generado sin confirmar) no cuenta: aún no protege
 * nada. Una sola consulta por clave primaria e índice.
 */
export async function mfaObligatoriaPendiente(db: Consultable, usuarioId: string, rol: NombreRol): Promise<boolean> {
  const consulta = await db.query<{ obligatoria: boolean; activa: boolean }>(
    `SELECT ($2::boolean OR EXISTS (
              SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
              WHERE ur.usuario_id = $1 AND r.exige_mfa
            )) AS obligatoria,
            EXISTS (SELECT 1 FROM mfa_totp WHERE usuario_id = $1 AND estado = 'activo') AS activa`,
    [usuarioId, rolPlataformaExigeMfa(rol)],
  );
  const fila = consulta.rows[0];
  return fila?.obligatoria === true && fila.activa !== true;
}

// ─────────────────────────────────────────────────────────────

/** Lo que hace falta saber de una persona para decidir si se le exige el código de seguridad. */
export interface SituacionMfa {
  /** Piso del servidor: owner/admin de plataforma o un rol de negocio con `roles.exige_mfa`. */
  obligatoriaBase: boolean;
  /** Su rol está marcado en la política del panel y la política está encendida (antes o después de su día). */
  enPolitica: boolean;
  /** El día (AAAA-MM-DD) de la política, si está encendida; si no, null. */
  politicaDesde: string | null;
  /** Tiene el código activo (uno `pendiente`, QR sin confirmar, no cuenta). */
  activa: boolean;
}

/**
 * Una sola consulta (claves primarias e índices): piso del servidor, política del panel (`politica_mfa`, 137) y estado
 * de su código. El rol de la política es el de la cuenta (`ROLES_DE_CUENTA`): owner y admin por su rol de plataforma;
 * el equipo, por su rol de negocio. Sin la fila (base sin la 137) la política cuenta como apagada.
 */
export async function situacionMfa(db: Consultable, usuarioId: string, rol: NombreRol): Promise<SituacionMfa> {
  const consulta = await db.query<{ base: boolean; en_politica: boolean | null; desde: string | null; activa: boolean }>(
    `SELECT ($2::boolean OR EXISTS (
              SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
              WHERE ur.usuario_id = $1 AND r.exige_mfa
            )) AS base,
            (SELECT p.encendida AND (
                      ($3::text IN ('owner', 'admin') AND $3::text = ANY(p.roles)) OR EXISTS (
                        SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
                        WHERE ur.usuario_id = $1 AND r.codigo = ANY(p.roles)))
               FROM politica_mfa p WHERE p.id = 1) AS en_politica,
            (SELECT to_char(p.exigida_desde, 'YYYY-MM-DD') FROM politica_mfa p WHERE p.id = 1 AND p.encendida) AS desde,
            EXISTS (SELECT 1 FROM mfa_totp WHERE usuario_id = $1 AND estado = 'activo') AS activa`,
    [usuarioId, rolPlataformaExigeMfa(rol), rol],
  );
  const fila = consulta.rows[0];
  return {
    obligatoriaBase: fila?.base === true,
    enPolitica: fila?.en_politica === true,
    politicaDesde: fila?.en_politica === true ? fila.desde : null,
    activa: fila?.activa === true,
  };
}

/**
 * ¿Está obligada (ya o desde un día programado)? Su rol marcado en la política encendida, o el piso del servidor puesto
 * a propósito (`CRM_MFA_OBLIGATORIA=encendido` o una fecha en `CRM_MFA_OBLIGATORIA_DESDE`) para su rol. Sin ninguna de
 * las dos, el código es opcional para todos: se puede activar y desactivar. Pura.
 */
export function mfaObligatoriaPara(situacion: SituacionMfa, regla: ReglaMfaObligatoria): boolean {
  return situacion.enPolitica || (situacion.obligatoriaBase && (regla.encendida || regla.desde !== null));
}

/** ¿Ya le rige (tenga o no el código)? El piso del servidor vigente para su rol, o el día de su política ya llegó. */
export function mfaObligadaAhora(situacion: SituacionMfa, regla: ReglaMfaObligatoria, ahora: Date = new Date()): boolean {
  if (situacion.obligatoriaBase && mfaObligatoriaVigente(regla, ahora)) return true;
  return situacion.enPolitica && politicaMfaVigente({ encendida: true, exigidaDesde: situacion.politicaDesde }, ahora);
}

/** ¿Se le bloquea todo menos «Mi cuenta»? Le rige y no tiene el código activo. */
export function mfaExigidaAhora(situacion: SituacionMfa, regla: ReglaMfaObligatoria, ahora: Date = new Date()): boolean {
  return !situacion.activa && mfaObligadaAhora(situacion, regla, ahora);
}

/**
 * Al entrar con la contraseña: ¿ya se le exige el código y no lo tiene activo? Entonces el panel la lleva directo a
 * activarlo (QR, primer código y códigos de respaldo) y después entra, sin pasar por pantallas que la API le negaría.
 * Lee las variables del servidor en el momento, como `GET /mfa`.
 */
export async function mfaPorActivarAlEntrar(db: Consultable, usuarioId: string, rol: NombreRol): Promise<boolean> {
  return mfaExigidaAhora(await situacionMfa(db, usuarioId, rol), reglaMfaObligatoria(process.env));
}

/**
 * El día que se avisa («Activa tu código de seguridad antes del …») mientras todavía no le rige: el más cercano entre
 * su política y el piso del servidor programado. null si ya le rige o si no hay nada programado para su rol.
 */
export function mfaExigidaDesde(situacion: SituacionMfa, regla: ReglaMfaObligatoria, ahora: Date = new Date()): string | null {
  if (mfaObligadaAhora(situacion, regla, ahora)) return null;
  const dias: string[] = [];
  if (situacion.enPolitica && situacion.politicaDesde) dias.push(situacion.politicaDesde);
  if (situacion.obligatoriaBase && regla.desde) dias.push(regla.desde.dia);
  return dias.sort()[0] ?? null;
}

/** Quién pregunta: basta su id y su rol de plataforma (un `Contexto` sirve). */
interface QuienPregunta {
  actor: { id: string };
  rol: Rol;
}

/**
 * Permisos que los roles de negocio de la configuración le dan a un usuario y que SÍ
 * cuentan: los del catálogo de contratos, menos los de plataforma.
 *
 * Se lee la tabla y no una constante porque el catálogo de la configuración lo revisa
 * y firma el cliente: cambiarlo no debería exigir desplegar. Lo que la tabla
 * conceda de `PERMISOS_DE_PLATAFORMA` se ignora aquí: un rol de negocio nunca
 * da poder de plataforma, diga lo que diga la matriz.
 */
export async function permisosDeNegocio(db: Consultable, usuarioId: string): Promise<CodigoPermiso[]> {
  const consulta = await db.query<{ permiso_codigo: string }>(
    `SELECT DISTINCT rp.permiso_codigo FROM usuario_roles ur
     JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
     WHERE ur.usuario_id = $1`,
    [usuarioId],
  );
  const catalogo: readonly string[] = PERMISOS;
  return consulta.rows
    .map(fila => fila.permiso_codigo)
    .filter((codigo): codigo is CodigoPermiso => catalogo.includes(codigo) && !esPermisoDePlataforma(codigo));
}

/**
 * Todos los permisos efectivos de un usuario: los de su rol de plataforma y
 * los de negocio que cuentan. Es lo que devuelve `/sesion/yo`. Desde la 079 el
 * rol `user` solo da el perfil propio: cada módulo llega por un rol de negocio.
 */
export async function permisosEfectivos(db: Consultable, usuarioId: string, rol: Rol): Promise<CodigoPermiso[]> {
  const base = rol.codigos();
  const negocio = await permisosDeNegocio(db, usuarioId);
  // Una función apagada en la instalación no la tiene nadie: tampoco sale
  // en el menú.
  return [...base, ...negocio.filter(codigo => !base.includes(codigo))].filter(codigo => !permisoApagado(codigo));
}

/**
 * El ámbito con el que quien pregunta tiene un permiso de módulo: `todos`,
 * `propios` (acotado a lo suyo) o `null` si no lo tiene. El rol de plataforma
 * admin/owner, `todos`. Con varios roles manda el más amplio. Es el ámbito de
 * `rol_permisos` (la matriz de la 080), el mismo que leen `alcanceClientes` y
 * `profesionalesPropios`.
 */
export async function ambitoEfectivo(db: Consultable, quien: QuienPregunta, permiso: CodigoPermiso): Promise<'todos' | 'propios' | null> {
  if (permisoApagado(permiso)) return null;
  if (quien.rol.puede(permiso)) return 'todos';
  if (esPermisoDePlataforma(permiso)) return null;
  const consulta = await db.query<{ todos: boolean | null; propios: boolean | null }>(
    `SELECT bool_or(rp.ambito = 'todos') AS todos, bool_or(rp.ambito = 'propios') AS propios
       FROM usuario_roles ur
       JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
      WHERE ur.usuario_id = $1 AND rp.permiso_codigo = $2`,
    [quien.actor.id, permiso],
  );
  const fila = consulta.rows[0];
  if (fila?.todos) return 'todos';
  if (fila?.propios) return 'propios';
  return null;
}

/**
 * ¿Puede quien pregunta usar este permiso? La única regla del CRM: la aplica
 * la guardia en cada ruta, y la usan los chequeos internos que deciden qué se
 * enseña (precios) o qué se deja hacer (kill switch global, nombrar admins).
 *
 * El rol de plataforma basta si lo da. Si no, un permiso de plataforma se
 * niega sin mirar la base; cualquier otro, lo da un rol de negocio. La
 * consulta va por clave primaria e índice y solo corre cuando hace falta.
 */
export async function puedeEfectivo(db: Consultable, quien: QuienPregunta, permiso: CodigoPermiso): Promise<boolean> {
  if (permisoApagado(permiso)) return false;
  if (quien.rol.puede(permiso)) return true;
  if (esPermisoDePlataforma(permiso)) return false;
  const consulta = await db.query<{ existe: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM usuario_roles ur
       JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
       WHERE ur.usuario_id = $1 AND rp.permiso_codigo = $2
     ) AS existe`,
    [quien.actor.id, permiso],
  );
  return consulta.rows[0]?.existe === true;
}
