import { ROLES_DE_CUENTA, type RolDeCuenta } from './roles-de-cuenta';

/**
 * **código de seguridad obligatorio por rol**, configurable desde el panel.
 *
 * Quien nombra administradores (Dirección, `usuario:otorgar-admin`) elige en «Usuarios» qué roles deben tener activo
 * el código de seguridad (la verificación en dos pasos) y desde qué día. Antes de ese día, quien está en uno de esos
 * roles y no lo tiene activo ve un aviso al entrar («Activa tu código de seguridad antes del …»); desde ese día (00:00
 * de Bogotá), solo puede usar «Mi cuenta» hasta activarlo, y la API rechaza lo demás con 403 `mfa_requerida`.
 *
 * La política es un interruptor del negocio y nace **apagada** (137 y 186): una instalación nueva no obliga a nadie.
 * Encenderla exige un día a partir de mañana, para que todos vean el aviso antes. Se guarda en una sola fila
 * (`politica_mfa`) y vale para toda la plataforma, porque Dirección y Administración no pertenecen a una sola negocio.
 *
 * Aparte, quien opera el servidor puede poner un mínimo explícito (`CRM_MFA_OBLIGATORIA`, `CRM_MFA_OBLIGATORIA_DESDE`;
 * vacías de fábrica). No es algo que el negocio configure: el panel no lo muestra.
 */

/** Código del rol que se elige: el de `ROLES_DE_CUENTA` (`owner`, `admin` o el rol de negocio). */
export type CodigoRolPolitica = RolDeCuenta['codigo'];

/**
 * Los roles que la política trae marcados de fábrica: Dirección, Administración, Gestión del negocio, Supervisión y
 * Auditoría (la propuesta al negocio). La 137 los copia y una prueba compara.
 */
export const ROLES_POLITICA_MFA_POR_DEFECTO: readonly CodigoRolPolitica[] = ['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'AUDITORIA'];

/** Lo que se guarda y se edita. */
export interface PoliticaMfa {
  /** Apagada (de fábrica): nadie queda obligado por el panel. */
  encendida: boolean;
  /** Día (AAAA-MM-DD) desde el que se exige, a las 00:00 de Bogotá. Obligatorio si está encendida. */
  exigidaDesde: string | null;
  /** Roles obligados (códigos de `ROLES_DE_CUENTA`). */
  roles: CodigoRolPolitica[];
}

/** Cuántas personas activas hay en un rol y cuántas ya tienen el código activo. */
export interface PersonasRolMfa {
  rol: CodigoRolPolitica;
  nombre: string;
  total: number;
  conCodigo: number;
}

/** Lo que devuelve `GET /mfa/politica`: la política, el día de hoy en Bogotá y cómo va cada rol. */
export interface ResumenPoliticaMfa extends PoliticaMfa {
  /** Hoy en Bogotá (AAAA-MM-DD): el panel no se fía del reloj del equipo para decir «ya rige». */
  hoy: string;
  /** La fecha ya llegó y la política está encendida. */
  vigente: boolean;
  actualizadoEn: string | null;
  actualizadoPor: string | null;
  /** Todos los roles que se pueden elegir, en el orden de `ROLES_DE_CUENTA`. */
  personas: PersonasRolMfa[];
  /** Personas de los roles marcados que aún no tienen el código activo (nombre y rol), para recordárselo. */
  pendientes: { nombre: string; rol: string }[];
}

/** Los roles que se pueden elegir (todos los que se ofrecen al crear una cuenta). */
export const ROLES_ELEGIBLES_POLITICA_MFA: readonly CodigoRolPolitica[] = ROLES_DE_CUENTA.map(rol => rol.codigo);

/** Colombia no cambia de hora: Bogotá = UTC−5 todo el año. */
const DESFASE_BOGOTA_MS = 5 * 60 * 60 * 1000;

/** El día (AAAA-MM-DD) de este instante en Bogotá. */
export function diaEnBogota(instante: Date = new Date()): string {
  return new Date(instante.getTime() - DESFASE_BOGOTA_MS).toISOString().slice(0, 10);
}

/** ¿Es un día que existe, escrito AAAA-MM-DD?. */
export function esDiaValido(valor: unknown): valor is string {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(valor)) return false;
  const fecha = new Date(`${valor}T12:00:00Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
}

/**
 * días enteros que faltan desde `hoy` hasta `dia` (los dos AAAA-MM-DD de Bogotá). 0 si es hoy o ya pasó; null si
 * alguno no es un día válido. Lo usa el aviso del panel («Faltan 7 días…»). Pura.
 */
export function diasHasta(dia: string, hoy: string): number | null {
  if (!esDiaValido(dia) || !esDiaValido(hoy)) return null;
  const diferencia = Math.round((Date.parse(`${dia}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, diferencia);
}

/** ¿La política exige el código en este instante? Encendida y su día ya empezó en Bogotá. */
export function politicaMfaVigente(politica: Pick<PoliticaMfa, 'encendida' | 'exigidaDesde'>, ahora: Date = new Date()): boolean {
  return politica.encendida && politica.exigidaDesde !== null && diaEnBogota(ahora) >= politica.exigidaDesde;
}

export type ResultadoPoliticaMfa =
  | { ok: true; valor: PoliticaMfa }
  | { ok: false; errores: { campo: string; mensaje: string }[] };

/**
 * Valida lo que se quiere guardar frente a lo que había. Reglas:
 * - los roles, de la lista que se ofrece; al menos uno si se enciende;
 * - encendida pide un día válido;
 * - al encenderla o al cambiar el día, ese día tiene que ser a partir de mañana (Bogotá): así nadie queda bloqueado
 *   sin haber visto el aviso. Guardar otra cosa con el día ya pasado (por ejemplo, sumar un rol) sí se puede.
 */
export function validarPoliticaMfa(cuerpo: unknown, anterior: PoliticaMfa, hoy: string): ResultadoPoliticaMfa {
  const errores: { campo: string; mensaje: string }[] = [];
  const origen = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  if (!origen) return { ok: false, errores: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };

  const encendida = origen.encendida;
  if (typeof encendida !== 'boolean') errores.push({ campo: 'encendida', mensaje: 'Indica si se exige o no.' });

  const crudos = origen.roles;
  const roles: CodigoRolPolitica[] = [];
  if (!Array.isArray(crudos)) {
    errores.push({ campo: 'roles', mensaje: 'Elige los roles.' });
  } else {
    for (const codigo of crudos) {
      const valido = ROLES_ELEGIBLES_POLITICA_MFA.find(rol => rol === codigo);
      if (!valido) {
        errores.push({ campo: 'roles', mensaje: 'Hay un rol que no existe.' });
        break;
      }
      if (!roles.includes(valido)) roles.push(valido);
    }
  }

  const fecha = origen.exigidaDesde;
  let exigidaDesde: string | null = null;
  if (fecha !== null && fecha !== undefined && fecha !== '') {
    if (esDiaValido(fecha)) exigidaDesde = fecha;
    else errores.push({ campo: 'exigidaDesde', mensaje: 'Escribe una fecha válida.' });
  }

  if (encendida === true) {
    if (roles.length === 0 && Array.isArray(crudos)) errores.push({ campo: 'roles', mensaje: 'Marca al menos un rol.' });
    if (exigidaDesde === null && !errores.some(e => e.campo === 'exigidaDesde')) {
      errores.push({ campo: 'exigidaDesde', mensaje: 'Elige desde qué día se exige.' });
    }
    const cambiaElDia = !anterior.encendida || anterior.exigidaDesde !== exigidaDesde;
    if (exigidaDesde !== null && cambiaElDia && exigidaDesde <= hoy) {
      errores.push({ campo: 'exigidaDesde', mensaje: 'Elige un día a partir de mañana, para que todos vean el aviso antes.' });
    }
  }

  if (errores.length > 0) return { ok: false, errores };
  // Ordenados como se muestran: el mismo arreglo siempre se guarda igual.
  const ordenados = ROLES_ELEGIBLES_POLITICA_MFA.filter(codigo => roles.includes(codigo));
  return { ok: true, valor: { encendida: encendida as boolean, exigidaDesde, roles: ordenados } };
}
