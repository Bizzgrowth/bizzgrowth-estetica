import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  describirLimites,
  esServicioDeEjemplo,
  type DetalleCampo,
  type ErrorFilaCsv,
  type EstadoVigencia,
  type HistorialPrecioVista,
  type ListaPreciosServicio,
  type PrecioServicioVista,
  type ResultadoImportacionPrecios,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import {
  ES_UUID,
  type DatosRegla,
  type Regla,
  describirVigencia,
  diaAnterior,
  esFecha,
  estadoVigencia,
  hoyBogota,
  leerCsvPrecios,
  seSolapan,
  validarRegla,
} from './reglas-precio';

/** Columnas de una regla con su servicio, con las fechas ya como texto AAAA-MM-DD. */
export const SQL_PRECIO = `
  SELECT pp.id, pp.servicio_id, p.codigo AS servicio_codigo, p.nombre AS servicio_nombre,
         p.activo AS servicio_activo, pp.tipo, pp.cantidad_desde, pp.cantidad_hasta, pp.zona, pp.unidad,
         pp.valor_cop, pp.forma_valor, to_char(pp.vigente_desde, 'YYYY-MM-DD') AS vigente_desde,
         to_char(pp.vigente_hasta, 'YYYY-MM-DD') AS vigente_hasta, pp.nota, pp.version,
         uc.nombre_completo AS creado_por, pp.creado_en, ua.nombre_completo AS actualizado_por, pp.actualizado_en
    FROM precios_servicio pp
    JOIN servicios p ON p.id = pp.servicio_id
    LEFT JOIN usuarios uc ON uc.id = pp.creado_por
    LEFT JOIN usuarios ua ON ua.id = pp.actualizado_por`;

export interface FilaPrecio {
  id: string;
  servicio_id: string;
  servicio_codigo: string;
  servicio_nombre: string;
  servicio_activo: boolean;
  tipo: Regla['tipo'];
  cantidad_desde: number | null;
  cantidad_hasta: number | null;
  zona: string | null;
  unidad: string;
  valor_cop: number;
  forma_valor: Regla['formaValor'];
  vigente_desde: string;
  vigente_hasta: string | null;
  nota: string | null;
  version: number;
  creado_por: string | null;
  creado_en: Date | string;
  actualizado_por: string | null;
  actualizado_en: Date | string;
}

export function reglaDe(fila: FilaPrecio): Regla {
  return {
    id: fila.id,
    tipo: fila.tipo,
    cantidadDesde: fila.cantidad_desde,
    cantidadHasta: fila.cantidad_hasta,
    zona: fila.zona,
    unidad: fila.unidad,
    valorCop: Number(fila.valor_cop),
    formaValor: fila.forma_valor,
    vigenteDesde: fila.vigente_desde,
    vigenteHasta: fila.vigente_hasta,
    version: Number(fila.version),
  };
}

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

export function vistaPrecio(fila: FilaPrecio, hoy: string): PrecioServicioVista {
  const regla = reglaDe(fila);
  return {
    id: fila.id,
    servicioId: fila.servicio_id,
    servicioCodigo: fila.servicio_codigo,
    servicioNombre: fila.servicio_nombre,
    servicioActivo: fila.servicio_activo,
    esEjemplo: esServicioDeEjemplo({ nombre: fila.servicio_nombre, codigo: fila.servicio_codigo }),
    tipo: regla.tipo,
    cantidadDesde: regla.cantidadDesde,
    cantidadHasta: regla.cantidadHasta,
    zona: regla.zona,
    unidad: regla.unidad,
    valorCop: regla.valorCop,
    formaValor: regla.formaValor,
    vigenteDesde: regla.vigenteDesde,
    vigenteHasta: regla.vigenteHasta,
    nota: fila.nota,
    version: regla.version,
    estado: estadoVigencia(regla, hoy),
    creadoPor: fila.creado_por,
    creadoEn: iso(fila.creado_en),
    actualizadoPor: fila.actualizado_por,
    actualizadoEn: iso(fila.actualizado_en),
  };
}

const ESTADOS_FILTRO = ['vigente', 'programada', 'vencida', 'todas'] as const;

export const EJEMPLO_NO_SE_EDITA =
  'Es un servicio de ejemplo: sus precios no se editan. Crea el servicio real y ponle sus precios.';

/** Error de la base que conviene traducir (disparador de solapes o CHECK de la 040). */
function codigoPg(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/**
 * Reglas de precio por servicio: listar, crear, editar, cambiar el
 * valor desde una fecha, ver el historial e importar un CSV.
 *
 * Solo para quien administra «Servicios» (`servicio:administrar`): nada de esto
 * lo lee el agente de IA, una plantilla o una campaña. Cada cambio queda con
 * sus valores en `precios_servicio_historial` (lo escribe la base) y, sin
 * los valores, en `auditoria`.
 */
@Injectable()
export class CasosPrecios {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async listar(contexto: Contexto, servicioId?: unknown, estado?: unknown): Promise<ListaPreciosServicio> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = hoyBogota();
    const filtroEstado = typeof estado === 'string' && estado ? estado : 'todas';
    if (!(ESTADOS_FILTRO as readonly string[]).includes(filtroEstado)) {
      throw new ErrorValidacion('Filtro inválido.', [{ campo: 'estado', mensaje: 'vigente, programada, vencida o todas.' }]);
    }
    const parametros: unknown[] = [cuentaId];
    let donde = 'WHERE pp.cuenta_id = $1';
    if (servicioId !== undefined && servicioId !== '') {
      if (typeof servicioId !== 'string' || !ES_UUID.test(servicioId)) {
        throw new ErrorValidacion('Filtro inválido.', [{ campo: 'servicioId', mensaje: 'Identificador inválido.' }]);
      }
      parametros.push(servicioId);
      donde += ` AND pp.servicio_id = $${parametros.length}`;
    }
    const filas = await this.db.query<FilaPrecio>(
      `${SQL_PRECIO} ${donde}
       ORDER BY p.nombre, pp.tipo, pp.cantidad_desde NULLS LAST, lower(pp.zona) NULLS LAST, pp.vigente_desde, pp.id`,
      parametros,
    );
    const items = filas.rows.map(fila => vistaPrecio(fila, hoy)).filter(v => filtroEstado === 'todas' || v.estado === (filtroEstado as EstadoVigencia));
    return { items, hoy };
  }

  async historial(contexto: Contexto, id: string): Promise<{ items: HistorialPrecioVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    await this.fila(cuentaId, id);
    const filas = await this.db.query<{
      version: number; operacion: 'creado' | 'editado'; antes: unknown; despues: unknown; origen: 'panel' | 'csv' | 'sql';
      motivo: string | null; hecho_por_nombre: string | null; hecho_en: Date | string;
    }>(
      `SELECT version, operacion, antes, despues, origen, motivo, hecho_por_nombre, hecho_en
         FROM precios_servicio_historial WHERE precio_id = $1 AND cuenta_id = $2 ORDER BY version DESC`,
      [id, cuentaId],
    );
    const objeto = (valor: unknown) => (typeof valor === 'string' ? (JSON.parse(valor) as Record<string, unknown>) : (valor as Record<string, unknown> | null));
    return {
      items: filas.rows.map(f => ({
        version: Number(f.version),
        operacion: f.operacion,
        antes: objeto(f.antes),
        despues: objeto(f.despues) ?? {},
        origen: f.origen,
        motivo: f.motivo,
        hechoPor: f.hecho_por_nombre,
        hechoEn: iso(f.hecho_en),
      })),
    };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<PrecioServicioVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const servicioId = typeof origen.servicioId === 'string' ? origen.servicioId : '';
    const validado = validarRegla(origen as never);
    const detalles: DetalleCampo[] = [...validado.detalles];
    if (!ES_UUID.test(servicioId)) detalles.unshift({ campo: 'servicioId', mensaje: 'Elige el servicio.' });
    if (detalles.length > 0 || !validado.datos) throw new ErrorValidacion('Revisa el precio.', detalles);
    const servicio = await this.servicio(cuentaId, servicioId);
    if (servicio.esEjemplo) throw new ErrorReglaNegocio(EJEMPLO_NO_SE_EDITA);
    await this.sinSolape(cuentaId, servicioId, validado.datos, null);

    const id = randomUUID();
    await this.escribir(() =>
      this.db.query(
        `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, unidad,
           valor_cop, forma_valor, vigente_desde, vigente_hasta, nota, origen, creado_por, actualizado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'panel',$14,$14)`,
        [id, cuentaId, servicioId, ...valoresDe(validado.datos), contexto.actor.id],
      ),
    );
    await this.auditar(contexto, cuentaId, 'precio_servicio_creado', id, null, resumenSinValor(servicioId, validado.datos, 1, 'panel'));
    return this.vista(cuentaId, id);
  }

  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<PrecioServicioVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.fila(cuentaId, id);
    if (esServicioDeEjemplo({ nombre: actual.servicio_nombre, codigo: actual.servicio_codigo })) {
      throw new ErrorReglaNegocio(EJEMPLO_NO_SE_EDITA);
    }
    const origen = objeto(cuerpo);
    const validado = validarRegla(origen as never);
    const detalles: DetalleCampo[] = [...validado.detalles];
    const motivo = motivoDe(origen.motivo);
    if (!motivo) detalles.push({ campo: 'motivo', mensaje: 'Di por qué cambia (queda en el historial), de 3 a 300 caracteres.' });
    if ('servicioId' in origen && origen.servicioId !== actual.servicio_id) {
      detalles.push({ campo: 'servicioId', mensaje: 'Una regla no cambia de servicio: crea otra.' });
    }
    if (detalles.length > 0 || !validado.datos || !motivo) throw new ErrorValidacion('Revisa el precio.', detalles);
    const datos = validado.datos;
    const antes = reglaDe(actual);
    if (
      antes.tipo === datos.tipo && antes.cantidadDesde === datos.cantidadDesde && antes.cantidadHasta === datos.cantidadHasta &&
      antes.zona === datos.zona && antes.unidad === datos.unidad && antes.valorCop === datos.valorCop &&
      antes.formaValor === datos.formaValor && antes.vigenteDesde === datos.vigenteDesde && antes.vigenteHasta === datos.vigenteHasta &&
      actual.nota === datos.nota
    ) {
      throw new ErrorValidacion('No cambiaste nada.', [{ campo: 'precio', mensaje: 'La regla quedó igual.' }]);
    }
    await this.sinSolape(cuentaId, actual.servicio_id, datos, id);
    await this.escribir(() =>
      this.db.query(
        `UPDATE precios_servicio
            SET tipo=$3, cantidad_desde=$4, cantidad_hasta=$5, zona=$6, unidad=$7, valor_cop=$8, forma_valor=$9,
                vigente_desde=$10, vigente_hasta=$11, nota=$12, origen='panel', motivo_cambio=$13, actualizado_por=$14
          WHERE id=$1 AND cuenta_id=$2`,
        [id, cuentaId, ...valoresDe(datos), motivo, contexto.actor.id],
      ),
    );
    const nueva = await this.vista(cuentaId, id);
    await this.auditar(
      contexto,
      cuentaId,
      'precio_servicio_editado',
      id,
      { version: antes.version, vigenteDesde: antes.vigenteDesde, vigenteHasta: antes.vigenteHasta },
      // Sin el motivo: es texto libre y podría llevar un valor; vive en el historial de precios.
      { ...resumenSinValor(actual.servicio_id, datos, nueva.version, 'panel'), valorCambio: antes.valorCop !== datos.valorCop },
    );
    return nueva;
  }

  /**
   * Cambiar el valor desde una fecha sin perder el anterior: la regla actual
   * termina el día antes y se abre otra igual con el valor nuevo hasta donde
   * terminaba la actual. Las dos cosas en una transacción.
   */
  async nuevoValor(contexto: Contexto, id: string, cuerpo: unknown): Promise<{ cerrada: PrecioServicioVista; nueva: PrecioServicioVista }> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.fila(cuentaId, id);
    if (esServicioDeEjemplo({ nombre: actual.servicio_nombre, codigo: actual.servicio_codigo })) {
      throw new ErrorReglaNegocio(EJEMPLO_NO_SE_EDITA);
    }
    const origen = objeto(cuerpo);
    const regla = reglaDe(actual);
    const detalles: DetalleCampo[] = [];
    const desde = typeof origen.desde === 'string' ? origen.desde.trim() : '';
    if (!esFecha(desde)) {
      detalles.push({ campo: 'desde', mensaje: 'La fecha desde la que rige el valor nuevo, AAAA-MM-DD.' });
    } else if (desde <= regla.vigenteDesde || (regla.vigenteHasta !== null && desde > regla.vigenteHasta)) {
      detalles.push({ campo: 'desde', mensaje: `Tiene que caer dentro de la vigencia de esta regla y después de su inicio (${describirVigencia(regla)}).` });
    }
    const validado = validarRegla({
      tipo: regla.tipo,
      cantidadDesde: regla.cantidadDesde,
      cantidadHasta: regla.cantidadHasta,
      zona: regla.zona,
      unidad: regla.unidad,
      valorCop: origen.valorCop,
      formaValor: regla.formaValor,
      vigenteDesde: esFecha(desde) ? desde : regla.vigenteDesde,
      vigenteHasta: regla.vigenteHasta,
      nota: actual.nota,
    });
    detalles.push(...validado.detalles);
    const motivo = motivoDe(origen.motivo);
    if (!motivo) detalles.push({ campo: 'motivo', mensaje: 'Di por qué cambia (queda en el historial), de 3 a 300 caracteres.' });
    if (detalles.length > 0 || !validado.datos || !motivo) throw new ErrorValidacion('Revisa el valor nuevo.', detalles);
    const datos = validado.datos;
    const nuevaId = randomUUID();
    await this.escribir(() =>
      this.db.transaccion(async cliente => {
        await cliente.query(
          `UPDATE precios_servicio SET vigente_hasta=$3, origen='panel', motivo_cambio=$4, actualizado_por=$5 WHERE id=$1 AND cuenta_id=$2`,
          [id, cuentaId, diaAnterior(desde), motivo, contexto.actor.id],
        );
        await cliente.query(
          `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, unidad,
             valor_cop, forma_valor, vigente_desde, vigente_hasta, nota, origen, motivo_cambio, creado_por, actualizado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'panel',$14,$15,$15)`,
          [nuevaId, cuentaId, actual.servicio_id, ...valoresDe(datos), motivo, contexto.actor.id],
        );
      }),
    );
    const cerrada = await this.vista(cuentaId, id);
    const nueva = await this.vista(cuentaId, nuevaId);
    await this.auditar(
      contexto,
      cuentaId,
      'precio_servicio_nuevo_valor',
      nuevaId,
      { reglaAnterior: id, vigenteHasta: cerrada.vigenteHasta },
      resumenSinValor(actual.servicio_id, datos, 1, 'panel'),
    );
    return { cerrada, nueva };
  }

  /**
   * Importa reglas desde un CSV (la lista real del negocio, entrego 32).
   * Validación estricta: con un solo error no se escribe nada. `simular`
   * valida todo (también los solapes con lo que ya hay) y no escribe.
   */
  async importarCsv(contexto: Contexto, cuerpo: unknown): Promise<ResultadoImportacionPrecios> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const simular = origen.simular === true;
    if (origen.simular !== undefined && typeof origen.simular !== 'boolean') {
      throw new ErrorValidacion('Revisa la importación.', [{ campo: 'simular', mensaje: 'true o false.' }]);
    }
    const leido = leerCsvPrecios(origen.csv);
    const errores: ErrorFilaCsv[] = [...leido.errores];

    // Códigos del catálogo de la cuenta.
    const codigos = [...new Set(leido.filas.map(f => f.codigo))];
    const catalogo = await this.db.query<{ id: string; codigo: string; nombre: string }>(
      `SELECT id, codigo, nombre FROM servicios WHERE cuenta_id = $1 AND codigo = ANY($2::text[])`,
      [cuentaId, codigos],
    );
    const porCodigo = new Map(catalogo.rows.map(p => [p.codigo, p]));
    const existentes = await this.reglasDe(cuentaId, catalogo.rows.map(p => p.id));
    const aceptadas: { linea: number; servicioId: string; datos: DatosRegla }[] = [];
    for (const fila of leido.filas) {
      const servicio = porCodigo.get(fila.codigo);
      if (!servicio) {
        errores.push({ linea: fila.linea, campo: 'codigo_servicio', mensaje: `No hay un servicio con el código «${fila.codigo}». Créalo primero en Servicios.` });
        continue;
      }
      if (esServicioDeEjemplo(servicio)) {
        errores.push({ linea: fila.linea, campo: 'codigo_servicio', mensaje: `«${fila.codigo}» es un servicio de ejemplo: no se le cargan precios reales.` });
        continue;
      }
      const choqueBase = (existentes.get(servicio.id) ?? []).find(r => seSolapan(r, fila.datos));
      if (choqueBase) {
        errores.push({
          linea: fila.linea,
          campo: 'fila',
          mensaje: `Se solapa con una regla que ya existe para ${fila.codigo}: ${describirLimites(choqueBase)}, ${describirVigencia(choqueBase)}.`,
        });
        continue;
      }
      const choqueArchivo = aceptadas.find(a => a.servicioId === servicio.id && seSolapan(a.datos, fila.datos));
      if (choqueArchivo) {
        errores.push({ linea: fila.linea, campo: 'fila', mensaje: `Se solapa con la línea ${choqueArchivo.linea} del mismo archivo.` });
        continue;
      }
      aceptadas.push({ linea: fila.linea, servicioId: servicio.id, datos: fila.datos });
    }
    errores.sort((a, b) => a.linea - b.linea);

    if (simular) return { simulado: true, filas: leido.leidas, creadas: 0, errores };
    if (errores.length > 0) {
      throw new ErrorValidacion(
        `El archivo tiene ${errores.length} error(es): no se importó nada.`,
        errores.slice(0, 200).map(e => ({ campo: `línea ${e.linea} · ${e.campo}`, mensaje: e.mensaje })),
      );
    }
    await this.escribir(() =>
      this.db.transaccion(async cliente => {
        for (const fila of aceptadas) {
          await cliente.query(
            `INSERT INTO precios_servicio (id, cuenta_id, servicio_id, tipo, cantidad_desde, cantidad_hasta, zona, unidad,
               valor_cop, forma_valor, vigente_desde, vigente_hasta, nota, origen, motivo_cambio, creado_por, actualizado_por)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'csv',$14,$15,$15)`,
            [randomUUID(), cuentaId, fila.servicioId, ...valoresDe(fila.datos), `Importación CSV (línea ${fila.linea})`, contexto.actor.id],
          );
        }
      }),
    );
    await this.auditar(contexto, cuentaId, 'precios_importados_csv', null, null, { filas: leido.leidas, creadas: aceptadas.length, origen: 'csv' });
    return { simulado: false, filas: leido.leidas, creadas: aceptadas.length, errores: [] };
  }

  //*********************************//
  //****  Apoyo                  ****//
  //*********************************//

  private async servicio(cuentaId: string, id: string): Promise<{ id: string; esEjemplo: boolean }> {
    const filas = await this.db.query<{ id: string; codigo: string; nombre: string }>(
      `SELECT id, codigo, nombre FROM servicios WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = filas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese servicio.');
    return { id: fila.id, esEjemplo: esServicioDeEjemplo(fila) };
  }

  private async fila(cuentaId: string, id: string): Promise<FilaPrecio> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese precio.');
    const filas = await this.db.query<FilaPrecio>(`${SQL_PRECIO} WHERE pp.id = $1 AND pp.cuenta_id = $2`, [id, cuentaId]);
    const fila = filas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese precio.');
    return fila;
  }

  private async vista(cuentaId: string, id: string): Promise<PrecioServicioVista> {
    return vistaPrecio(await this.fila(cuentaId, id), hoyBogota());
  }

  private async reglasDe(cuentaId: string, servicioIds: string[]): Promise<Map<string, Regla[]>> {
    const mapa = new Map<string, Regla[]>();
    if (servicioIds.length === 0) return mapa;
    const filas = await this.db.query<FilaPrecio>(
      `${SQL_PRECIO} WHERE pp.cuenta_id = $1 AND pp.servicio_id = ANY($2::uuid[])`,
      [cuentaId, servicioIds],
    );
    for (const fila of filas.rows) {
      const lista = mapa.get(fila.servicio_id) ?? [];
      lista.push(reglaDe(fila));
      mapa.set(fila.servicio_id, lista);
    }
    return mapa;
  }

  /** Antes de escribir, con un mensaje que dice con qué choca. El disparador de la 040 es la última palabra. */
  private async sinSolape(cuentaId: string, servicioId: string, datos: DatosRegla, excepto: string | null): Promise<void> {
    const reglas = (await this.reglasDe(cuentaId, [servicioId])).get(servicioId) ?? [];
    const choque = reglas.find(r => r.id !== excepto && seSolapan(r, datos));
    if (choque) {
      throw new ErrorConflicto('Se solapa con otra regla del mismo servicio.', [
        { campo: 'precio', mensaje: `Choca con «${describirLimites(choque)}», ${describirVigencia(choque)}. Cambia los límites o las fechas, o cierra la otra antes.` },
      ]);
    }
  }

  /** Traduce lo que rechaza la base (otra escritura simultánea, un CHECK) a un error que se entiende. */
  private async escribir<T>(trabajo: () => Promise<T>): Promise<T> {
    try {
      return await trabajo();
    } catch (error) {
      if (codigoPg(error) === '23P01') {
        throw new ErrorConflicto('Se solapa con otra regla del mismo servicio (alguien la acaba de guardar). Vuelve a cargar la lista.');
      }
      if (codigoPg(error) === '23514') throw new ErrorValidacion('La base rechazó el precio.', [{ campo: 'precio', mensaje: 'Revisa los límites y las fechas.' }]);
      throw error;
    }
  }

  private async auditar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recursoId: string | null,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown>,
  ): Promise<void> {
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso: 'precio_servicio', recursoId, solicitudId: contexto.solicitudId, antes, despues });
  }
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  return cuerpo as Record<string, unknown>;
}

function motivoDe(valor: unknown): string | null {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  return texto.length >= 3 && texto.length <= 300 ? texto : null;
}

/** Los valores de una regla en el orden de las columnas tipo…nota. */
function valoresDe(datos: DatosRegla): unknown[] {
  return [
    datos.tipo,
    datos.cantidadDesde,
    datos.cantidadHasta,
    datos.zona,
    datos.unidad,
    datos.valorCop,
    datos.formaValor,
    datos.vigenteDesde,
    datos.vigenteHasta,
    datos.nota,
  ];
}

/** Lo que va a `auditoria`: la regla SIN su valor (AUDITORÍA no ve precios internos). */
function resumenSinValor(servicioId: string, datos: DatosRegla, version: number, origen: string): Record<string, unknown> {
  return {
    servicioId,
    tipo: datos.tipo,
    limites: describirLimites(datos),
    vigenteDesde: datos.vigenteDesde,
    vigenteHasta: datos.vigenteHasta,
    version,
    origen,
  };
}
