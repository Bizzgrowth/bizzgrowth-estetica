/**
 * quién puede conectar números de WhatsApp, con UN solo dueño: el permiso `conexiones:administrar`
 * del CRM (módulo «Conexiones», rol «Gestión del negocio»; Dirección y Administración de la plataforma lo tienen todo).
 * Lo usan las dos puertas de Chatwoot, «Números por QR» (`numeros-qr.ts`) y «Números oficiales» (`numeros-oficiales.ts`),
 * y «Conexiones» lo enseña (quién puede y cómo se da). Antes cada puerta decidía con el rol `administrator` de Chatwoot y
 * la lista `CRM_NUMEROS_QR_USUARIOS` del servidor, y el CRM con su permiso: dos dueños para lo mismo.
 *
 * La regla, para la persona de Chatwoot que llama (sesión ya verificada contra Chatwoot, `sesion-chatwoot.ts`):
 *  1. Si su usuario de Chatwoot está VINCULADO a un usuario del CRM («Pipeline › Asesoras en Chatwoot», tabla
 *     `usuarios_chatwoot`, migración 094), decide el CRM y nada más: puede si ese usuario está activo y tiene el permiso.
 *     Quitarle el rol en el CRM le quita la puerta en Chatwoot al momento, aunque esté en la lista del servidor. Su rol en
 *     Chatwoot no cuenta: quien puede en el CRM, puede en Chatwoot (paridad).
 *  2. Si NO está vinculado, la lista del servidor `CRM_NUMEROS_QR_USUARIOS` queda como RESPALDO, y solo para un
 *     `administrator` de Chatwoot (la regla de antes). Sirve para las cuentas que no se pueden vincular (las de la
 *     plataforma: el vínculo es solo para usuarios del negocio) y para no dejar a nadie fuera el día del despliegue.
 *     Vacía, nadie sin vínculo puede (antes, vacía era «cualquier administrador»: abría la puerta por omisión).
 *
 * Por qué así y no «la lista se suma siempre» ni «se ignora»: sumarla siempre dejaría al servidor dar un permiso que el
 * CRM quitó (dos dueños); ignorarla dejaría fuera, al desplegar, a quien hoy conecta con una cuenta de plataforma. El
 * correo no se usa para emparejar: en Chatwoot un administrador puede crear un usuario con cualquier correo.
 */
import { FabricaRol, PERMISO_CONEXIONES, type NombreRol } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import { puedeEfectivo } from '../../nucleo/guardia';
import type { PersonaDeChatwoot } from './sesion-chatwoot';

const ADMINISTRADOR = 'administrator';

/** `crm`: lo decidió el permiso del CRM; `respaldo`: la lista del servidor, para alguien sin vínculo. */
export type ViaPermiso = 'crm' | 'respaldo';

export interface DecisionConectar {
  permitido: boolean;
  via: ViaPermiso | null;
  /** Por qué no, en palabras del negocio (para el 403). `null` si puede. */
  motivo: string | null;
}

export const MOTIVO_SIN_PERMISO_CRM =
  'Tu usuario del CRM no tiene el permiso «Conexiones». Pídele a quien administra el CRM el rol «Gestión del negocio» (CRM › Usuarios).';
export const MOTIVO_SIN_VINCULO =
  'Tu usuario de Chatwoot no está vinculado a un usuario del CRM con el permiso «Conexiones». Se vincula en el CRM: Pipeline › Asesoras en Chatwoot.';

/** La cuenta del negocio: la activa más antigua (la misma regla que `quitar-linea.ts` y la ficha). */
const SQL_CUENTA_NEGOCIO = `(SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1)`;

/**
 * Decide si esa persona de Chatwoot puede conectar números. Sin base (dobles de pruebas antiguas), solo el respaldo.
 * Lanza si la base falla: quien llama responde con error, nunca supone que puede.
 */
export async function decidirQuienConecta(
  db: Pick<BaseDatos, 'query'> | undefined,
  persona: PersonaDeChatwoot,
  respaldo: readonly number[],
): Promise<DecisionConectar> {
  if (db) {
    const fila = (
      await db.query<{ id: string; rol: NombreRol; estado: string }>(
        `SELECT u.id, u.rol, u.estado
           FROM usuarios_chatwoot v JOIN usuarios u ON u.id = v.usuario_id
          WHERE v.cuenta_id = ${SQL_CUENTA_NEGOCIO} AND v.chatwoot_user_id = $1
          LIMIT 1`,
        [persona.id],
      )
    ).rows[0];
    if (fila) {
      const puede = fila.estado === 'activo' && (await puedeEfectivo(db, { actor: { id: fila.id }, rol: FabricaRol.desde(fila.rol) }, PERMISO_CONEXIONES));
      return puede ? { permitido: true, via: 'crm', motivo: null } : { permitido: false, via: null, motivo: MOTIVO_SIN_PERMISO_CRM };
    }
  }
  if (persona.rol === ADMINISTRADOR && respaldo.includes(persona.id)) return { permitido: true, via: 'respaldo', motivo: null };
  return { permitido: false, via: null, motivo: MOTIVO_SIN_VINCULO };
}

/** Una persona que puede conectar números, para la tarjeta de «Conexiones». */
export interface PersonaConPermiso {
  nombre: string;
  /** El rol de negocio que le da el permiso («Gestión del negocio») o el de la plataforma. */
  rol: string;
  /** `vinculada`: también en Chatwoot; `sin_vincular`: solo en el CRM; `plataforma`: cuenta de la plataforma (no se vincula). */
  chatwoot: 'vinculada' | 'sin_vincular' | 'plataforma';
  chatwootUserId: number | null;
}

/**
 * Quién tiene el permiso en el CRM (activos, personas, sin demo), con su vínculo a Chatwoot. Las cuentas de la plataforma
 * (Dirección y Administración) también lo tienen: salen como `plataforma`.
 */
export async function personasConPermiso(db: Pick<BaseDatos, 'query'>, cuentaId: string): Promise<PersonaConPermiso[]> {
  const filas = (
    await db.query<{ id: string; nombre_completo: string; rol: NombreRol; roles: string | null; chatwoot_user_id: number | null }>(
      `SELECT u.id, u.nombre_completo, u.rol,
              (SELECT string_agg(r.nombre, ', ' ORDER BY r.nombre) FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = u.id) AS roles,
              v.chatwoot_user_id
         FROM usuarios u
         LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = $1 AND v.usuario_id = u.id
        WHERE u.estado = 'activo' AND u.tipo = 'humano' AND NOT u.es_demo
          AND (u.cuenta_id = $1 OR u.rol IN ('owner', 'admin'))
        ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    )
  ).rows;
  const salida: PersonaConPermiso[] = [];
  for (const f of filas) {
    if (!(await puedeEfectivo(db, { actor: { id: f.id }, rol: FabricaRol.desde(f.rol) }, PERMISO_CONEXIONES))) continue;
    const plataforma = f.rol === 'owner' || f.rol === 'admin';
    const chatwootUserId = f.chatwoot_user_id === null ? null : Number(f.chatwoot_user_id);
    salida.push({
      nombre: f.nombre_completo,
      rol: plataforma ? (f.rol === 'owner' ? 'Dirección (plataforma)' : 'Administración (plataforma)') : (f.roles ?? 'Sin rol'),
      chatwoot: chatwootUserId !== null ? 'vinculada' : plataforma ? 'plataforma' : 'sin_vincular',
      chatwootUserId,
    });
  }
  return salida;
}
