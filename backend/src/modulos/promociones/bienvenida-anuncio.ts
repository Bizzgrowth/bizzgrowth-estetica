import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import {
  LIMITES_BIENVENIDA_ANUNCIO,
  bienvenidaCorresponde,
  erroresBienvenidaAnuncio,
  type BienvenidaAnuncio,
  type EntradaBienvenidaAnuncio,
  type PeticionBienvenidaAnuncio,
  type RespuestaBienvenidaAnuncio,
  type TipoBienvenidaAnuncio,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { exigirCuenta } from '../exigir';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOY_BOGOTA = `(now() AT TIME ZONE '${ZONA_HORARIA}')::date`;

interface Fila {
  id: string;
  tipo: TipoBienvenidaAnuncio;
  referencia: string;
  nombre: string;
  enfoque: string;
  promocion_id: string | null;
  habilitada: boolean;
  actualizado_en: Date | string;
  promocion_descripcion: string | null;
}

/**
 * (C): bienvenida por anuncio. El negocio define, por anuncio (id de Meta) o por campaña (palabra del titular), el
 * enfoque del saludo de la IA y, si quiere, la promoción de «Promociones» que va con él. No duplica Promociones: solo la
 * enlaza; la IA la cuenta por el camino de siempre (vigente, encendida y solo a quien le aplica). Apagada por defecto.
 */
@Injectable()
export class CasosBienvenidaAnuncio {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
  ) {}

  //****  Agente (token de servicio): solo lee  ****//

  async paraElAgente(cuerpo: unknown): Promise<RespuestaBienvenidaAnuncio> {
    const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Partial<PeticionBienvenidaAnuncio>;
    const anuncio = { id: typeof o.anuncioId === 'string' ? o.anuncioId.slice(0, 64) : null, titular: typeof o.titular === 'string' ? o.titular.slice(0, 300) : null };
    const vacia: RespuestaBienvenidaAnuncio = { enfoque: null, promocionId: null };
    if (!anuncio.id && !anuncio.titular) return vacia;
    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return vacia;
    const filas = await this.db.query<Fila & { vigente: boolean }>(
      `SELECT b.*, NULL::text AS promocion_descripcion,
              (p.id IS NOT NULL AND p.habilitada AND p.inicio <= ${HOY_BOGOTA} AND p.fin >= ${HOY_BOGOTA}) AS vigente
         FROM bienvenidas_anuncio b LEFT JOIN promociones p ON p.id = b.promocion_id
        WHERE b.cuenta_id = $1 AND b.habilitada ORDER BY (b.tipo = 'anuncio') DESC, b.creado_en, b.id`,
      [cuentaId],
    );
    // El anuncio concreto gana a la campaña.
    const f = filas.rows.find(x => bienvenidaCorresponde(x, anuncio));
    return f ? { enfoque: f.enfoque, promocionId: f.vigente ? f.promocion_id : null } : vacia;
  }

  //****  Panel («Promociones»)  ****//

  async listar(contexto: Contexto): Promise<BienvenidaAnuncio[]> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query<Fila>(
      `SELECT b.*, p.descripcion AS promocion_descripcion FROM bienvenidas_anuncio b LEFT JOIN promociones p ON p.id = b.promocion_id
        WHERE b.cuenta_id = $1 ORDER BY b.creado_en DESC, b.id LIMIT ${LIMITES_BIENVENIDA_ANUNCIO.tope}`,
      [cuentaId],
    );
    return r.rows.map(f => this.vista(f));
  }

  async guardar(contexto: Contexto, id: string | null, cuerpo: unknown): Promise<BienvenidaAnuncio[]> {
    const cuentaId = exigirCuenta(contexto);
    if (id !== null && !ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa bienvenida.');
    const errores = erroresBienvenidaAnuncio(cuerpo);
    if (errores.length) throw new ErrorValidacion('Revisa la bienvenida.', errores);
    const c = cuerpo as EntradaBienvenidaAnuncio;
    if (c.promocionId) {
      const p = await this.db.query(`SELECT 1 FROM promociones WHERE id = $1 AND cuenta_id = $2`, [c.promocionId, cuentaId]);
      if ((p.rowCount ?? 0) === 0) throw new ErrorValidacion('Revisa la bienvenida.', [{ campo: 'promocionId', mensaje: 'Esa promoción no existe.' }]);
    }
    if (id === null) {
      const n = await this.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM bienvenidas_anuncio WHERE cuenta_id = $1`, [cuentaId]);
      if (Number(n.rows[0]?.n ?? 0) >= LIMITES_BIENVENIDA_ANUNCIO.tope) throw new ErrorValidacion('Demasiadas bienvenidas.', [{ campo: 'referencia', mensaje: `Hasta ${LIMITES_BIENVENIDA_ANUNCIO.tope}.` }]);
    }
    const nuevoId = id ?? randomUUID();
    try {
      const r =
        id === null
          ? await this.db.query(
              `INSERT INTO bienvenidas_anuncio (id, cuenta_id, tipo, referencia, nombre, enfoque, promocion_id, habilitada) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [nuevoId, cuentaId, c.tipo, c.referencia.trim(), c.nombre.trim(), c.enfoque.trim(), c.promocionId ?? null, c.habilitada],
            )
          : await this.db.query(
              `UPDATE bienvenidas_anuncio SET tipo = $3, referencia = $4, nombre = $5, enfoque = $6, promocion_id = $7, habilitada = $8, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`,
              [id, cuentaId, c.tipo, c.referencia.trim(), c.nombre.trim(), c.enfoque.trim(), c.promocionId ?? null, c.habilitada],
            );
      if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa bienvenida.');
    } catch (error) {
      if (/bienvenidas_anuncio_referencia/.test((error as Error).message)) throw new ErrorConflicto('Ya hay una bienvenida para ese anuncio o esa campaña.');
      throw error;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: id === null ? 'bienvenida_anuncio_creada' : 'bienvenida_anuncio_editada',
      recurso: 'bienvenida_anuncio',
      recursoId: nuevoId,
      solicitudId: contexto.solicitudId,
      despues: { tipo: c.tipo, habilitada: c.habilitada, conPromocion: Boolean(c.promocionId) },
    });
    return this.listar(contexto);
  }

  async borrar(contexto: Contexto, id: string): Promise<BienvenidaAnuncio[]> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa bienvenida.');
    const r = await this.db.query(`DELETE FROM bienvenidas_anuncio WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa bienvenida.');
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'bienvenida_anuncio_borrada', recurso: 'bienvenida_anuncio', recursoId: id, solicitudId: contexto.solicitudId, despues: {} });
    return this.listar(contexto);
  }

  private vista(f: Fila): BienvenidaAnuncio {
    return {
      id: f.id,
      tipo: f.tipo,
      referencia: f.referencia,
      nombre: f.nombre,
      enfoque: f.enfoque,
      promocionId: f.promocion_id,
      promocionDescripcion: f.promocion_descripcion,
      habilitada: f.habilitada,
      actualizadoEn: new Date(f.actualizado_en).toISOString(),
    };
  }
}

type Peticion = { contexto: Contexto };

/** `/api/promociones/bienvenidas`: ver con `promociones:ver`; crear, editar y borrar con `promociones:administrar`. */
@Controller('promociones/bienvenidas')
export class ControladorBienvenidaAnuncioPanel {
  constructor(@Inject(CasosBienvenidaAnuncio) private readonly casos: CasosBienvenidaAnuncio) {}

  @Get()
  @Permiso('promociones:ver')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  @Post()
  @HttpCode(200)
  @Permiso('promociones:administrar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, null, cuerpo);
  }

  @Put(':id')
  @Permiso('promociones:administrar')
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, id, cuerpo);
  }

  @Delete(':id')
  @Permiso('promociones:administrar')
  borrar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.borrar(p.contexto, id);
  }
}

/** `/api/interno/agente/bienvenida-anuncio`: el agente (token de servicio), solo lee. */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorBienvenidaAnuncioAgente {
  constructor(@Inject(CasosBienvenidaAnuncio) private readonly casos: CasosBienvenidaAnuncio) {}

  @Post('bienvenida-anuncio')
  @HttpCode(200)
  leer(@Body() cuerpo: unknown) {
    return this.casos.paraElAgente(cuerpo);
  }
}
