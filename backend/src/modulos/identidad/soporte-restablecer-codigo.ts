import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { Auditor } from '../../nucleo/auditor';
import { CasosMfa } from './casos-mfa';

/**
 * Soporte: restablecer el código de seguridad (verificación en dos pasos) de una persona cuando nadie del negocio
 * puede hacerlo desde «Usuarios» (por ejemplo, la única persona de Dirección perdió el celular y sus códigos de
 * respaldo). Hace lo mismo que el botón «Restablecer» de Usuarios (`CasosMfa.restablecerPorSoporte`) y queda en la
 * auditoría. No se escribe nada a mano en la base.
 *
 * Uso, en el servidor, con el correo de la persona y el motivo:
 *   docker exec -e CORREO='persona@negocio.co' -e MOTIVO='Perdió el celular y los códigos' crm-negocio-api \
 *     node -e "require('./dist/backend/src/modulos/identidad/soporte-restablecer-codigo').principal()"
 * Lee `DATABASE_URL` del propio contenedor.
 */
export async function principal(): Promise<void> {
  const correo = (process.env.CORREO ?? '').trim();
  const motivo = (process.env.MOTIVO ?? '').trim();
  if (!correo || !motivo) throw new Error('Faltan CORREO y MOTIVO.');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Falta DATABASE_URL.');

  const cliente = new Client({ connectionString: url });
  await cliente.connect();
  const db = {
    query: (texto: string, params: unknown[] = []) => cliente.query(texto, params),
    transaccion: async <T>(trabajo: (c: Client) => Promise<T>): Promise<T> => {
      await cliente.query('BEGIN');
      try {
        const resultado = await trabajo(cliente);
        await cliente.query('COMMIT');
        return resultado;
      } catch (error) {
        await cliente.query('ROLLBACK');
        throw error;
      }
    },
  };
  // Restablecer no lee ni escribe secretos: no hace falta la llave de cifrado.
  const sinCifrado = {
    cifrar: () => {
      throw new Error('No se usa al restablecer.');
    },
    descifrar: () => {
      throw new Error('No se usa al restablecer.');
    },
  };
  try {
    const casos = new CasosMfa(db as never, sinCifrado as never, new Auditor(db as never));
    const r = await casos.restablecerPorSoporte(correo, motivo, randomUUID());
    process.stdout.write(
      `Listo: se restableció el código de seguridad de ${r.persona}. Al entrar con su contraseña, el CRM le pedirá activarlo de nuevo si su rol lo exige.\n`,
    );
  } finally {
    await cliente.end();
  }
}
