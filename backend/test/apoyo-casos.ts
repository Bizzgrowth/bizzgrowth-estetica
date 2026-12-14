import { randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, type NombreRol } from '../../contratos/src/index';
import type { Contexto } from '../src/nucleo/contexto';
import { comoBaseDatos } from './apoyo-pglite';

/**
 * Apoyo para probar casos de uso contra PostgreSQL real (PGlite) con el
 * migrador real: `BaseDatos` con transacciones, un cifrador que no cifra (la
 * prueba mira la lógica, no el AES) y datos mínimos de una cuenta.
 */

type Cliente = { query: (texto: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number }> };

/** `comoBaseDatos` más `transaccion`, que los casos de uso usan para escribir. */
export function baseConTransaccion(pg: PGlite) {
  const base = comoBaseDatos(pg);
  return {
    ...base,
    async transaccion<T>(trabajo: (cliente: Cliente) => Promise<T>): Promise<T> {
      return pg.transaction(async tx =>
        trabajo({
          async query(texto: string, params: unknown[] = []) {
            const resultado = await tx.query(texto, params);
            const filas = resultado.rows as any[];
            return { rows: filas, rowCount: filas.length > 0 ? filas.length : (resultado.affectedRows ?? 0) };
          },
        }),
      );
    },
  };
}

/** Deja el texto tal cual: en la base queda «cifrado» lo mismo que se escribió. */
export const cifradorTransparente = {
  cifrar: (texto: string) => texto,
  descifrar: (texto: string) => texto,
  abrir: (texto: string | null) => texto,
  sellar: (texto: string | null) => texto,
};

export function contextoDe(cuentaId: string, usuarioId: string, rol: NombreRol = 'user', nombre = 'Persona'): Contexto {
  return {
    solicitudId: randomUUID(),
    cuentaId,
    actor: { id: usuarioId, rol, cuentaId, email: `${usuarioId}@prueba.co`, nombreCompleto: nombre, estado: 'activo' },
    rol: FabricaRol.desde(rol),
  };
}

/**
 * publica la dirección de «Inteligencia artificial › Datos del negocio» (la que dicen la IA y la plantilla de
 * confirmación de Meta). `null` quita lo publicado: queda la de siempre (`IA_POR_DEFECTO.negocio.direccion`).
 */
export async function publicarDireccionNegocio(pg: PGlite, cuentaId: string, direccion: string | null): Promise<void> {
  if (direccion === null) {
    await pg.query(`DELETE FROM ia_configuracion WHERE cuenta_id = $1 AND estado = 'publicada'`, [cuentaId]);
    return;
  }
  const negocio = JSON.stringify({ negocio: { nombre: null, direccion, comoLlegar: null, telefono: null } });
  await pg.query(
    `INSERT INTO ia_configuracion (cuenta_id, estado, contenido, version, revision) VALUES ($1, 'publicada', $2::jsonb, 1, 1)
     ON CONFLICT (cuenta_id, estado) DO UPDATE SET contenido = ia_configuracion.contenido || EXCLUDED.contenido`,
    [cuentaId, negocio],
  );
}

export async function crearCuenta(pg: PGlite, costoAsesoria = 0): Promise<string> {
  const cuentaId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  await pg.query(
    `INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, costo_asesoria_cop) VALUES ($1, 'Asistente', $2)`,
    [cuentaId, costoAsesoria],
  );
  return cuentaId;
}

/**
 * Un servicio del catálogo de la cuenta (inventado). Desde la agenda de la IA solo aparta y confirma con
 * un servicio activo del catálogo: las pruebas de la agenda crean el suyo. Devuelve su id.
 */
export async function crearServicio(pg: PGlite, cuentaId: string, nombre: string, opciones: { activo?: boolean; demo?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo, es_demo) VALUES ($1, $2, $3, $4, 'Prueba', 'Inventado para las pruebas', $5, $6)`,
    [id, cuentaId, `P-${id.slice(0, 8)}`, nombre, opciones.activo !== false, opciones.demo === true],
  );
  return id;
}

/**
 * Una persona del equipo (`user`) con sus roles de negocio. Desde la 079 el rol
 * `user` solo trae la sesión y desde la 080 no existe BASE_ANTERIOR: cada módulo
 * llega por un rol (`MATRIZ_ROLES`).
 */
export async function crearUsuario(pg: PGlite, cuentaId: string, nombre: string, rolesNegocio: string[] = []): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`,
    [id, nombre, `${id}@prueba.co`, cuentaId],
  );
  for (const codigo of rolesNegocio) {
    await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = $2`, [id, codigo]);
  }
  return id;
}

export async function crearProfesional(pg: PGlite, cuentaId: string, nombre = 'Profesional Prueba'): Promise<string> {
  const usuarioId = await crearUsuario(pg, cuentaId, nombre);
  const id = randomUUID();
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, $4)`, [
    id,
    cuentaId,
    usuarioId,
    nombre,
  ]);
  return id;
}

export interface DatosCliente {
  nombres?: string;
  primerApellido?: string;
  segundoApellido?: string | null;
  documento?: string | null;
  telefono?: string;
  email?: string | null;
  direccion?: string | null;
  fechaNacimiento?: string | null;
  sexoGenero?: string | null;
}

export async function crearCliente(pg: PGlite, cuentaId: string, datos: DatosCliente = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado,
       tipo_documento, documento_cifrado, documento_hash, telefono_cifrado, telefono_hash, email_cifrado,
       direccion_cifrado, fecha_nacimiento, sexo_genero)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      id,
      cuentaId,
      datos.nombres ?? 'Ana',
      datos.primerApellido ?? 'Prueba',
      datos.segundoApellido ?? null,
      datos.documento === null ? null : 'CC',
      datos.documento === undefined ? '1000000001' : datos.documento,
      datos.documento === null ? null : randomUUID().replace(/-/g, ''),
      datos.telefono ?? '+573001112233',
      randomUUID().replace(/-/g, ''),
      datos.email ?? null,
      datos.direccion ?? null,
      datos.fechaNacimiento ?? null,
      datos.sexoGenero ?? null,
    ],
  );
  return id;
}

export async function crearLead(pg: PGlite, cuentaId: string, clienteId: string | null = null): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id)
     VALUES ($1, $2, 'Lead Prueba', '+573009998877', $3, 'whatsapp', $4, $5)`,
    [id, cuentaId, randomUUID().replace(/-/g, ''), clienteId ? 'convertido' : 'nuevo', clienteId],
  );
  return id;
}

/** Cita insertada a mano, sin pasar por la agenda (para fijar fechas a voluntad). */
export async function crearCitaDirecta(
  pg: PGlite,
  datos: {
    cuentaId: string;
    clienteId: string;
    profesionalId: string;
    tipo?: string;
    estado?: string;
    inicio: string;
    creadoEn?: string;
    creadaPor?: string | null;
    canal?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  const inicio = new Date(datos.inicio);
  const fin = new Date(inicio.getTime() + 30 * 60_000);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado, creado_en, creada_por, canal_creacion)
     VALUES ($1,$2,$3,$4,$5,'Asesoría',$6,$7,$8,coalesce($9::timestamptz, now()),$10,$11)`,
    [
      id,
      datos.cuentaId,
      datos.clienteId,
      datos.profesionalId,
      datos.tipo ?? 'asesoria',
      inicio.toISOString(),
      fin.toISOString(),
      datos.estado ?? 'propuesta',
      datos.creadoEn ?? null,
      datos.creadaPor ?? null,
      datos.canal ?? null,
    ],
  );
  return id;
}

export async function auditoriaDe(pg: PGlite, accion: string): Promise<{ recurso_id: string | null; antes: any; despues: any; actor_id: string | null }[]> {
  const resultado = await pg.query<{ recurso_id: string | null; antes: any; despues: any; actor_id: string | null }>(
    `SELECT recurso_id, antes, despues, actor_id FROM auditoria WHERE accion = $1 ORDER BY ocurrido_en`,
    [accion],
  );
  return resultado.rows;
}
