import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  LOTE_CARGA_CLIENTES,
  OPCIONES_LEADS_CARGA_CLIENTES,
  type CargaClientesVista,
  type ClaseFilaCargaClientes,
  type EstadoCargaClientes,
  type MotivoErrorCargaClientes,
  type OpcionLeadsCargaClientes,
  type ResumenCargaClientes,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { CasosCrm, type ClaveVaciaCliente } from '../crm/casos-crm';
import { exigirCuenta } from '../exigir';
import { leerArchivoClientes, type FilaCliente } from './reglas-carga-clientes';

/**
 * «Clientes › Cargar clientes». La base del negocio (~15.400 clientes, un listado de
 * las asesoras o una exportación de otro sistema) entra sin digitar:
 *
 *  1. **Revisar** (`revisar`): lee el archivo y lo cruza con el CRM sin escribir nada. Dice cuántos son nuevos, cuántos
 *     ya son clientes (por documento o celular), cuántos hoy son leads, cuántos se repiten en el archivo y cuántos tienen
 *     error, con la línea y el motivo (nunca el dato).
 *  2. **Cargar** (`iniciar`): guarda cada fila CIFRADA (`cargas_clientes_filas.datos_cifrado`) con lo que se vio al
 *     revisar, y la deja en marcha. Una sola carga en curso por cuenta.
 *  3. **En segundo plano** (`avanzar`, lo llama `TrabajoCargaClientes`): de a {@link LOTE_CARGA_CLIENTES} filas,
 *     cada una se vuelve a cruzar con el CRM (lo de la fila anterior ya cuenta) y:
 *       - nueva: se crea el cliente (`CasosCrm.crearClienteDe`: misma validación, mismas columnas cifradas, misma
 *         auditoría, con `carga_id`);
 *       - ya cliente: se completa SOLO lo que le falta (`CasosCrm.llenarVaciosClienteDe`); nunca se pisa nada;
 *       - hoy lead: con «pasar» (por defecto), se crea el cliente con los datos del archivo y el lead pasa a él
 *         (`CasosCrm.pasarAClienteDe`, origen `carga`: sale del pipeline de leads); con «dejar», no se carga;
 *       - repetida o con error: no se carga.
 *     Al terminar cada fila se borran sus datos cifrados. El avance se lee de la base (`detalle`).
 *
 * **Deduplicación**: por documento (su hash, el mismo `documento_hash` de `clientes`) y por celular (`telefono_hash`),
 * contra el CRM y dentro del archivo. Un celular que ya es de otro cliente con otro documento es un error (madre e hija
 * con el mismo número, un número reciclado): no se une a quien no es.
 *
 * **Auditoría**: la revisión, el inicio, la cancelación y el fin de cada carga, con cifras; cada cliente creado o
 * completado, con su `cliente_creado` o `cliente_actualizado` de siempre. Nunca un nombre, un documento o un celular.
 */

/** Lo que dice el cruce de una fila con el CRM. */
export type Cruce =
  | { clase: 'nuevo' }
  | { clase: 'existente'; clienteId: string }
  | { clase: 'lead'; leadId: string }
  | { clase: 'repetida' }
  | { clase: 'error'; motivo: MotivoErrorCargaClientes };

interface ClienteHash {
  id: string;
  telefono_hash: string;
  documento_hash: string | null;
}

interface LeadHash {
  id: string;
  telefono_hash: string;
  cliente_id: string | null;
  estado: string;
}

/** Lo que el cruce necesita saber del CRM, por hash. */
export interface FotoCrm {
  clientesPorCelular: Map<string, ClienteHash>;
  clientesPorDocumento: Map<string, ClienteHash>;
  leadsPorCelular: Map<string, LeadHash>;
}

/**
 * El cruce de una fila (pura). `vistos`: los hashes de las filas anteriores del archivo (se marcan aquí).
 *  - Documento de un cliente: ese cliente (se completa).
 *  - Celular de un cliente: ese cliente, salvo que tenga OTRO documento (error: es otra persona).
 *  - Celular de un lead: el lead (o su cliente, si ya pasó).
 *  - Nada: nuevo.
 */
export function cruzarFila(foto: FotoCrm, hashes: { celular: string; documento: string | null }, vistos?: Set<string>): Cruce {
  if (vistos) {
    const claves = [`c:${hashes.celular}`, ...(hashes.documento ? [`d:${hashes.documento}`] : [])];
    if (claves.some(c => vistos.has(c))) return { clase: 'repetida' };
    for (const c of claves) vistos.add(c);
  }
  const porDocumento = hashes.documento ? foto.clientesPorDocumento.get(hashes.documento) : undefined;
  if (porDocumento) return { clase: 'existente', clienteId: porDocumento.id };
  const porCelular = foto.clientesPorCelular.get(hashes.celular);
  if (porCelular) {
    if (hashes.documento && porCelular.documento_hash && porCelular.documento_hash !== hashes.documento) return { clase: 'error', motivo: 'celular_de_otra_persona' };
    return { clase: 'existente', clienteId: porCelular.id };
  }
  const lead = foto.leadsPorCelular.get(hashes.celular);
  if (lead?.cliente_id) return { clase: 'existente', clienteId: lead.cliente_id };
  if (lead && lead.estado !== 'convertido') return { clase: 'lead', leadId: lead.id };
  return { clase: 'nuevo' };
}

interface FilaCargaBd {
  id: string;
  cuenta_id: string;
  nombre: string;
  estado: EstadoCargaClientes;
  leads: OpcionLeadsCargaClientes;
  total: number;
  procesadas: number;
  creados: number;
  completados: number;
  sin_cambios: number;
  leads_pasados: number;
  omitidas: number;
  con_error: number;
  creada_por: string | null;
  creada_por_nombre: string | null;
  creada_en: Date | string;
  terminada_en: Date | string | null;
}

export interface ResultadoAvanceCarga {
  procesadas: number;
  terminada: boolean;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());
/** Errores que se muestran en la revisión, como mucho. */
const ERRORES_EN_RESUMEN = 50;

@Injectable()
export class CasosCargaClientes {
  private readonly log = new Logger('CargaClientes');

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(CasosCrm) private readonly crm: Pick<CasosCrm, 'crearClienteDe' | 'llenarVaciosClienteDe' | 'pasarAClienteDe'>,
  ) {}

  private hashes(fila: FilaCliente): { celular: string; documento: string | null } {
    return { celular: this.sellador.hash(fila.celular), documento: fila.documento ? this.sellador.hash(fila.documento) : null };
  }

  /** La foto del CRM para estas filas: los clientes y los leads con sus celulares o documentos (solo ids y hashes). */
  private async foto(cuentaId: string, filas: readonly FilaCliente[]): Promise<FotoCrm> {
    const celulares = [...new Set(filas.map(f => this.sellador.hash(f.celular)))];
    const documentos = [...new Set(filas.flatMap(f => (f.documento ? [this.sellador.hash(f.documento)] : [])))];
    const clientes = await this.db.query<ClienteHash>(
      `SELECT id, telefono_hash, documento_hash FROM clientes
       WHERE cuenta_id = $1 AND (telefono_hash = ANY($2::varchar[]) OR documento_hash = ANY($3::varchar[]))`,
      [cuentaId, celulares, documentos],
    );
    const leads = await this.db.query<LeadHash>(
      `SELECT id, telefono_hash, cliente_id, estado FROM leads WHERE cuenta_id = $1 AND telefono_hash = ANY($2::varchar[])`,
      [cuentaId, celulares],
    );
    const foto: FotoCrm = { clientesPorCelular: new Map(), clientesPorDocumento: new Map(), leadsPorCelular: new Map() };
    for (const p of clientes.rows) {
      foto.clientesPorCelular.set(p.telefono_hash, p);
      if (p.documento_hash) foto.clientesPorDocumento.set(p.documento_hash, p);
    }
    for (const l of leads.rows) foto.leadsPorCelular.set(l.telefono_hash, l);
    return foto;
  }

  /** El archivo leído y cruzado, fila por fila (con las de error de la lectura). */
  private async cruzarArchivo(cuentaId: string, contenido: unknown) {
    const archivo = leerArchivoClientes(contenido);
    const foto = await this.foto(cuentaId, archivo.validas);
    const vistos = new Set<string>();
    const cruces = archivo.validas.map(fila => ({ fila, cruce: cruzarFila(foto, this.hashes(fila), vistos) }));
    return { archivo, cruces };
  }

  //****  Revisar (no escribe nada salvo la auditoría)  ****//

  /** `POST /api/carga-clientes/revisar` `{ contenido }`: el resumen sin datos de las personas. */
  async revisar(contexto: Contexto, cuerpo: unknown): Promise<ResumenCargaClientes> {
    const cuentaId = exigirCuenta(contexto);
    const { archivo, cruces } = await this.cruzarArchivo(cuentaId, objeto(cuerpo)['contenido']);
    const resumen = this.resumen(archivo, cruces);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'carga_clientes_revisada',
      recurso: 'carga_clientes',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { filas: resumen.filas, nuevos: resumen.nuevos, existentes: resumen.existentes, leads: resumen.leads, repetidas: resumen.repetidas, conError: resumen.conError },
    });
    return resumen;
  }

  private resumen(archivo: ReturnType<typeof leerArchivoClientes>, cruces: { fila: FilaCliente; cruce: Cruce }[]): ResumenCargaClientes {
    const cuenta = (c: ClaseFilaCargaClientes) => cruces.filter(x => x.cruce.clase === c).length;
    const errores = [
      ...archivo.errores,
      ...cruces.flatMap(x => (x.cruce.clase === 'error' ? [{ linea: x.fila.linea, motivo: x.cruce.motivo }] : [])),
    ].sort((a, b) => a.linea - b.linea);
    const porMotivo: ResumenCargaClientes['porMotivo'] = {};
    for (const e of errores) porMotivo[e.motivo] = (porMotivo[e.motivo] ?? 0) + 1;
    return {
      filas: archivo.filas,
      columnas: archivo.columnas,
      separador: archivo.separador,
      nuevos: cuenta('nuevo'),
      existentes: cuenta('existente'),
      leads: cuenta('lead'),
      repetidas: cuenta('repetida'),
      conError: errores.length,
      porMotivo,
      errores: errores.slice(0, ERRORES_EN_RESUMEN),
      sinTipoDocumento: archivo.sinTipoDocumento,
      documentoDescartado: archivo.documentoDescartado,
      avisos: archivo.avisos,
    };
  }

  //****  Cargar  ****//

  /** `POST /api/carga-clientes` `{ nombre, contenido, leads? }`: guarda las filas cifradas y la deja en marcha. */
  async iniciar(contexto: Contexto, cuerpo: unknown): Promise<CargaClientesVista> {
    const cuentaId = exigirCuenta(contexto);
    const entrada = objeto(cuerpo);
    const nombre = typeof entrada['nombre'] === 'string' ? entrada['nombre'].replace(/\s+/g, ' ').trim() : '';
    if (nombre.length < 3 || nombre.length > 120) {
      throw new ErrorValidacion('Ponle un nombre a la carga.', [{ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres (p. ej. «Base noviembre»).' }]);
    }
    const leads = (entrada['leads'] ?? 'pasar') as OpcionLeadsCargaClientes;
    if (!OPCIONES_LEADS_CARGA_CLIENTES.includes(leads)) throw new ErrorValidacion('Opción no válida.', [{ campo: 'leads', mensaje: '«pasar» o «dejar».' }]);
    const { archivo, cruces } = await this.cruzarArchivo(cuentaId, entrada['contenido']);
    const aCargar = cruces.filter(x => x.cruce.clase === 'nuevo' || x.cruce.clase === 'existente' || x.cruce.clase === 'lead');
    if (aCargar.length === 0) {
      throw new ErrorValidacion('No hay clientes para cargar en el archivo.', [{ campo: 'contenido', mensaje: 'Todas las filas tienen error o se repiten: revisa el resumen.' }]);
    }
    const abierta = await this.db.query(`SELECT 1 FROM cargas_clientes WHERE cuenta_id = $1 AND estado = 'en_curso' LIMIT 1`, [cuentaId]);
    if ((abierta.rowCount ?? 0) > 0) throw new ErrorConflicto('Ya hay una carga de clientes en curso: espera a que termine o cancélala.');

    const id = randomUUID();
    const errores = archivo.errores.length + cruces.filter(x => x.cruce.clase === 'error').length;
    const repetidas = cruces.filter(x => x.cruce.clase === 'repetida').length;
    try {
      await this.db.transaccion(async cliente => {
        await cliente.query(
          `INSERT INTO cargas_clientes (id, cuenta_id, nombre, leads, total, creada_por) VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, cuentaId, nombre, leads, archivo.filas, contexto.actor.id],
        );
        // Las de error y las repetidas quedan terminadas desde ya (sin datos); el resto, pendientes y cifradas.
        const filas: unknown[][] = [
          ...archivo.errores.map(e => [e.linea, 'error', null, 'omitida', 'error', e.motivo]),
          ...cruces.map(({ fila, cruce }) =>
            cruce.clase === 'error'
              ? [fila.linea, 'error', null, 'omitida', 'error', cruce.motivo]
              : cruce.clase === 'repetida'
                ? [fila.linea, 'repetida', null, 'omitida', 'repetida', null]
                : [fila.linea, cruce.clase, this.cifrador.cifrar(JSON.stringify(fila)), 'pendiente', null, null],
          ),
        ];
        for (let i = 0; i < filas.length; i += 500) {
          const tramo = filas.slice(i, i + 500);
          const valores: unknown[] = [id, cuentaId];
          const marcas = tramo.map(f => {
            const base = valores.length;
            valores.push(...f);
            return `($1, $2, ${f.map((_, j) => `$${base + j + 1}`).join(', ')})`;
          });
          await cliente.query(
            `INSERT INTO cargas_clientes_filas (carga_id, cuenta_id, linea, clase, datos_cifrado, estado, resultado, motivo) VALUES ${marcas.join(', ')}`,
            valores,
          );
        }
        await cliente.query(`UPDATE cargas_clientes SET con_error = $2, omitidas = $3, procesadas = $4 WHERE id = $1`, [id, errores, repetidas, errores + repetidas]);
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505') throw new ErrorConflicto('Ya hay una carga de clientes en curso: espera a que termine o cancélala.');
      throw error;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'carga_clientes_iniciada',
      recurso: 'carga_clientes',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { filas: archivo.filas, aCargar: aCargar.length, repetidas, conError: errores, leads },
    });
    this.log.log(`Carga de clientes ${id}: ${aCargar.length} filas en marcha (${repetidas} repetidas, ${errores} con error).`);
    return this.detalle(contexto, id);
  }

  //****  Consultar y cancelar  ****//

  async listar(contexto: Contexto): Promise<CargaClientesVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.db.query<FilaCargaBd>(`${SQL_CARGA} WHERE c.cuenta_id = $1 ORDER BY c.creada_en DESC LIMIT 20`, [cuentaId]);
    return r.rows.map(vista);
  }

  async detalle(contexto: Contexto, id: string): Promise<CargaClientesVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const r = await this.db.query<FilaCargaBd>(`${SQL_CARGA} WHERE c.id = $1 AND c.cuenta_id = $2`, [id, cuentaId]);
    if (!r.rows[0]) throw new ErrorNoEncontrado('No encontramos esa carga.');
    return vista(r.rows[0]);
  }

  /** `POST /api/carga-clientes/:id/cancelar`: lo pendiente no se carga y sus datos cifrados se borran. Lo hecho se queda. */
  async cancelar(contexto: Contexto, id: string): Promise<CargaClientesVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.detalle(contexto, id);
    if (actual.estado !== 'en_curso') throw new ErrorConflicto('Esa carga ya terminó.');
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `UPDATE cargas_clientes_filas SET estado = 'omitida', resultado = 'cancelada', datos_cifrado = NULL, hecha_en = now()
         WHERE carga_id = $1 AND cuenta_id = $2 AND estado = 'pendiente'`,
        [id, cuentaId],
      );
      await this.contar(cliente, id);
      await cliente.query(`UPDATE cargas_clientes SET estado = 'cancelada', terminada_en = now() WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    });
    const final = await this.detalle(contexto, id);
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'carga_clientes_cancelada', recurso: 'carga_clientes', recursoId: id, solicitudId: contexto.solicitudId, despues: cifras(final) });
    return final;
  }

  //****  Avanzar (segundo plano)  ****//

  /** Un lote de una carga en curso. Nunca deja una fila a medias: cada una termina hecha, omitida o fallida. */
  async avanzar(id: string): Promise<ResultadoAvanceCarga> {
    const carga = (await this.db.query<{ cuenta_id: string; leads: OpcionLeadsCargaClientes; creada_por: string | null; estado: string }>(
      `SELECT cuenta_id, leads, creada_por, estado FROM cargas_clientes WHERE id = $1`,
      [id],
    )).rows[0];
    if (!carga || carga.estado !== 'en_curso') return { procesadas: 0, terminada: true };
    const filas = await this.db.query<{ linea: number; datos_cifrado: string | null }>(
      `SELECT linea, datos_cifrado FROM cargas_clientes_filas WHERE carga_id = $1 AND estado = 'pendiente' ORDER BY linea LIMIT ${LOTE_CARGA_CLIENTES}`,
      [id],
    );
    const quien = { cuentaId: carga.cuenta_id, actorId: carga.creada_por, solicitudId: randomUUID(), origen: 'carga' as const };
    for (const f of filas.rows) {
      const hecho = await this.procesarFila(id, quien, carga.leads, f.datos_cifrado).catch((error: unknown) => {
        // Un fallo nuestro (la base, un bug): la fila queda fallida con el código, sin datos, y la carga sigue.
        this.log.warn(`Carga de clientes ${id}, línea ${f.linea}: ${String((error as Error).message).slice(0, 160)}`);
        return { estado: 'fallida' as const, resultado: 'error', motivo: 'fallo_interno', clienteId: null };
      });
      await this.db.query(
        `UPDATE cargas_clientes_filas SET estado = $3, resultado = $4, motivo = $5, cliente_id = $6, datos_cifrado = NULL, hecha_en = now()
         WHERE carga_id = $1 AND linea = $2`,
        [id, f.linea, hecho.estado, hecho.resultado, hecho.motivo, hecho.clienteId],
      );
    }
    await this.contar(this.db, id);
    const quedan = await this.db.query(`SELECT 1 FROM cargas_clientes_filas WHERE carga_id = $1 AND estado = 'pendiente' LIMIT 1`, [id]);
    if ((quedan.rowCount ?? 0) > 0) return { procesadas: filas.rows.length, terminada: false };
    const cerrada = await this.db.query(`UPDATE cargas_clientes SET estado = 'terminada', terminada_en = now() WHERE id = $1 AND estado = 'en_curso' RETURNING id`, [id]);
    if ((cerrada.rowCount ?? 0) > 0) {
      const final = (await this.db.query<FilaCargaBd>(`${SQL_CARGA} WHERE c.id = $1`, [id])).rows[0]!;
      await this.auditor.registrar({ cuentaId: carga.cuenta_id, actorId: carga.creada_por, accion: 'carga_clientes_terminada', recurso: 'carga_clientes', recursoId: id, solicitudId: randomUUID(), despues: cifras(vista(final)) });
      this.log.log(`Carga de clientes ${id} terminada: ${JSON.stringify(cifras(vista(final)))}.`);
    }
    return { procesadas: filas.rows.length, terminada: true };
  }

  /** Una fila: se vuelve a cruzar con el CRM de ahora y se aplica. */
  private async procesarFila(
    cargaId: string,
    quien: { cuentaId: string; actorId: string | null; solicitudId: string; origen: 'carga' },
    leads: OpcionLeadsCargaClientes,
    datosCifrado: string | null,
  ): Promise<{ estado: 'hecha' | 'omitida' | 'fallida'; resultado: string; motivo: string | null; clienteId: string | null }> {
    if (!datosCifrado) return { estado: 'fallida', resultado: 'error', motivo: 'sin_datos', clienteId: null };
    const fila = JSON.parse(this.cifrador.descifrar(datosCifrado)) as FilaCliente;
    const cruce = cruzarFila(await this.foto(quien.cuentaId, [fila]), this.hashes(fila));
    const ficha = {
      nombres: fila.nombres,
      primerApellido: fila.primerApellido,
      segundoApellido: fila.segundoApellido,
      tipoDocumento: fila.tipoDocumento,
      documento: fila.documento,
      telefono: fila.celular,
      email: fila.email,
      fechaNacimiento: fila.fechaNacimiento,
      sexoGenero: fila.sexoGenero,
      direccion: fila.direccion,
      canalOrigen: 'local',
    };
    try {
      if (cruce.clase === 'error') return { estado: 'omitida', resultado: 'error', motivo: cruce.motivo, clienteId: null };
      if (cruce.clase === 'repetida') return { estado: 'omitida', resultado: 'repetida', motivo: null, clienteId: null };
      if (cruce.clase === 'nuevo') {
        const clienteId = await this.crm.crearClienteDe(quien, ficha, cargaId);
        return { estado: 'hecha', resultado: 'creado', motivo: null, clienteId };
      }
      if (cruce.clase === 'existente') {
        const valores: Partial<Record<ClaveVaciaCliente, string | null>> = {};
        if (fila.segundoApellido) valores.segundoApellido = fila.segundoApellido;
        if (fila.documento && fila.tipoDocumento) {
          valores.tipoDocumento = fila.tipoDocumento;
          valores.documento = fila.documento;
        }
        if (fila.fechaNacimiento) valores.fechaNacimiento = fila.fechaNacimiento;
        if (fila.email) valores.email = fila.email;
        if (fila.direccion) valores.direccion = fila.direccion;
        const escritos = Object.keys(valores).length ? await this.crm.llenarVaciosClienteDe(quien, cruce.clienteId, valores) : [];
        return { estado: 'hecha', resultado: escritos.length ? 'completado' : 'sin_cambios', motivo: null, clienteId: cruce.clienteId };
      }
      // Hoy es lead.
      if (leads === 'dejar') return { estado: 'omitida', resultado: 'lead_dejado', motivo: null, clienteId: null };
      const clienteId = await this.crm.crearClienteDe(quien, ficha, cargaId);
      await this.crm.pasarAClienteDe({ ...quien, detalle: { cargaId } }, cruce.leadId);
      return { estado: 'hecha', resultado: 'lead_pasado', motivo: null, clienteId };
    } catch (error) {
      if (error instanceof ErrorConflicto) {
        const motivo: MotivoErrorCargaClientes = cruce.clase === 'existente' ? 'documento_de_otra_persona' : 'celular_de_otra_persona';
        return { estado: 'omitida', resultado: 'error', motivo, clienteId: null };
      }
      if (error instanceof ErrorValidacion) return { estado: 'omitida', resultado: 'error', motivo: 'datos_no_validos', clienteId: null };
      throw error;
    }
  }

  /** Las cifras de la carga, contadas de sus filas (una sola fuente). */
  private async contar(ejecutor: { query: (sql: string, p: unknown[]) => Promise<unknown> }, id: string): Promise<void> {
    await ejecutor.query(
      `UPDATE cargas_clientes c SET
         procesadas = x.procesadas, creados = x.creados, completados = x.completados, sin_cambios = x.sin_cambios,
         leads_pasados = x.leads_pasados, omitidas = x.omitidas, con_error = x.con_error
       FROM (SELECT count(*) FILTER (WHERE estado <> 'pendiente')::int AS procesadas,
                    count(*) FILTER (WHERE resultado = 'creado')::int AS creados,
                    count(*) FILTER (WHERE resultado = 'completado')::int AS completados,
                    count(*) FILTER (WHERE resultado = 'sin_cambios')::int AS sin_cambios,
                    count(*) FILTER (WHERE resultado = 'lead_pasado')::int AS leads_pasados,
                    count(*) FILTER (WHERE resultado IN ('repetida', 'lead_dejado', 'cancelada'))::int AS omitidas,
                    count(*) FILTER (WHERE resultado = 'error')::int AS con_error
             FROM cargas_clientes_filas WHERE carga_id = $1) x
       WHERE c.id = $1`,
      [id],
    );
  }
}

const SQL_CARGA = `SELECT c.id, c.cuenta_id, c.nombre, c.estado, c.leads, c.total, c.procesadas, c.creados, c.completados, c.sin_cambios,
       c.leads_pasados, c.omitidas, c.con_error, c.creada_por, u.nombre_completo AS creada_por_nombre, c.creada_en, c.terminada_en
  FROM cargas_clientes c LEFT JOIN usuarios u ON u.id = c.creada_por`;

function vista(f: FilaCargaBd): CargaClientesVista {
  const total = Number(f.total);
  const procesadas = Number(f.procesadas);
  return {
    id: f.id,
    nombre: f.nombre,
    estado: f.estado,
    leads: f.leads,
    total,
    procesadas,
    creados: Number(f.creados),
    completados: Number(f.completados),
    sinCambios: Number(f.sin_cambios),
    leadsPasados: Number(f.leads_pasados),
    omitidas: Number(f.omitidas),
    conError: Number(f.con_error),
    avance: f.estado === 'terminada' ? 100 : total > 0 ? Math.min(100, Math.floor((procesadas * 100) / total)) : 0,
    creadaPor: f.creada_por_nombre,
    creadaEn: iso(f.creada_en)!,
    terminadaEn: iso(f.terminada_en),
  };
}

/** Las cifras de una carga para la auditoría (sin datos de las personas). */
function cifras(v: CargaClientesVista): Record<string, number | string> {
  return { estado: v.estado, total: v.total, creados: v.creados, completados: v.completados, sinCambios: v.sinCambios, leadsPasados: v.leadsPasados, omitidas: v.omitidas, conError: v.conError };
}
