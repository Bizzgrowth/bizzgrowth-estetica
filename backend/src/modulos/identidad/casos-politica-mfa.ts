import { Injectable } from '@nestjs/common';
import {
  ROLES_DE_CUENTA,
  diaEnBogota,
  politicaMfaVigente,
  validarPoliticaMfa,
  type CodigoRolPolitica,
  type PoliticaMfa,
  type ResumenPoliticaMfa,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorValidacion } from '../../nucleo/errores-http';

interface FilaPolitica {
  encendida: boolean;
  exigida_desde: string | null;
  roles: string[];
  actualizado_en: Date | null;
  actualizado_por: string | null;
}

/**
 * la política del código de seguridad (verificación en dos pasos) por rol, que decide el negocio en
 * «Usuarios». La edita quien nombra administradores (`usuario:otorgar-admin`, Dirección): decide cómo deben proteger
 * su acceso las cuentas que esa misma persona nombra. Quien la guarda pasa por la guardia como cualquiera: si ya le
 * rige y no tiene su código activo, primero lo activa.
 *
 * Lo que hace cumplir la política no está aquí: está en la guardia (`situacionMfa`, `mfaExigidaAhora`) y en `GET /mfa`
 * (`CasosMfa.estado`), que leen la misma fila.
 */
@Injectable()
export class CasosPoliticaMfa {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async obtener(_contexto: Contexto, ahora: Date = new Date()): Promise<ResumenPoliticaMfa> {
    const fila = await this.leer();
    const politica = this.comoPolitica(fila);
    const personas = await this.db.query<{ nombre_completo: string; roles: string[]; activa: boolean }>(
      `SELECT u.nombre_completo,
              CASE WHEN u.rol IN ('owner', 'admin') THEN ARRAY[u.rol::text]
                   ELSE COALESCE((SELECT array_agg(r.codigo::text ORDER BY r.codigo) FROM usuario_roles ur
                                  JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = u.id), ARRAY[]::text[])
              END AS roles,
              EXISTS (SELECT 1 FROM mfa_totp m WHERE m.usuario_id = u.id AND m.estado = 'activo') AS activa
         FROM usuarios u
        WHERE u.estado = 'activo'
        ORDER BY u.nombre_completo`,
    );
    const marcados = new Set<string>(politica.roles);
    const nombreDe = (codigo: string): string => ROLES_DE_CUENTA.find(rol => rol.codigo === codigo)?.nombre ?? codigo;
    const resumen = ROLES_DE_CUENTA.map(rol => {
      const del = personas.rows.filter(p => p.roles.includes(rol.codigo));
      return { rol: rol.codigo, nombre: rol.nombre, total: del.length, conCodigo: del.filter(p => p.activa).length };
    });
    const pendientes = personas.rows
      .filter(p => !p.activa && p.roles.some(codigo => marcados.has(codigo)))
      .map(p => ({ nombre: p.nombre_completo, rol: nombreDe(p.roles.find(codigo => marcados.has(codigo)) ?? '') }));
    return {
      ...politica,
      hoy: diaEnBogota(ahora),
      vigente: politicaMfaVigente(politica, ahora),
      actualizadoEn: fila.actualizado_en ? fila.actualizado_en.toISOString() : null,
      actualizadoPor: fila.actualizado_por,
      personas: resumen,
      pendientes,
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown, ahora: Date = new Date()): Promise<ResumenPoliticaMfa> {
    const anterior = this.comoPolitica(await this.leer());
    const resultado = validarPoliticaMfa(cuerpo, anterior, diaEnBogota(ahora));
    if (!resultado.ok) throw new ErrorValidacion(resultado.errores[0]?.mensaje ?? 'Revisa los datos.', resultado.errores);
    const nueva = resultado.valor;
    await this.db.query(
      `UPDATE politica_mfa
          SET encendida = $1, exigida_desde = $2::date, roles = $3::text[], actualizado_por = $4, actualizado_en = now()
        WHERE id = 1`,
      [nueva.encendida, nueva.exigidaDesde, nueva.roles, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'politica_mfa_cambiada',
      recurso: 'politica_mfa',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { ...anterior },
      despues: { ...nueva },
    });
    return this.obtener(contexto, ahora);
  }

  /** La fila única; si faltara (no debería: la 137 la crea), la crea apagada con los valores de fábrica. */
  private async leer(): Promise<FilaPolitica> {
    const consulta = await this.db.query<FilaPolitica>(
      `SELECT encendida, to_char(exigida_desde, 'YYYY-MM-DD') AS exigida_desde, roles, actualizado_en, actualizado_por
         FROM politica_mfa WHERE id = 1`,
    );
    if (consulta.rows[0]) return consulta.rows[0];
    await this.db.query(`INSERT INTO politica_mfa (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    return this.leer();
  }

  private comoPolitica(fila: FilaPolitica): PoliticaMfa {
    const roles = ROLES_DE_CUENTA.map(rol => rol.codigo).filter((codigo): codigo is CodigoRolPolitica => fila.roles.includes(codigo));
    return { encendida: fila.encendida, exigidaDesde: fila.exigida_desde, roles };
  }
}
