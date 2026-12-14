import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  PERMISO_IA_GESTIONAR,
  PERMISO_RESPUESTAS_IA_CHATWOOT,
  type CategoriaCorreccionIa,
  type CodigoPermiso,
  type CorreccionIaVista,
  type InformeCorreccionesIa,
  type InformeCorreccionesIaCsv,
  type ListaCorreccionesIa,
  type MarcaRespuestaIaVista,
  type PaginaRespuestasIa,
  type RespuestaIaVista,
  type RespuestasConversacionIa,
} from '../../comun/contratos';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirConversacionVisible } from '../../nucleo/ambito-propios';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { BuscadorClientesIa, type BusquedaCliente, leerBusquedaCliente, type ResultadoBusquedaCliente } from './busqueda-cliente-ia';
import {
  informeCsv,
  informeMensual,
  leerBandejaInforme,
  leerRangoMeses,
  leerSeparadorCsv,
  type MarcaParaInforme,
} from './informe-correcciones-ia';
import {
  antesQue,
  conPersona,
  CONVERSACIONES_POR_PAGINA,
  CORRECCIONES_POR_LISTA,
  cursorDe,
  despuesDe,
  type FiltrosRespuestas,
  leerEstadoCorrecciones,
  leerFiltros,
  leerMarca,
  type MensajeConAdjuntos,
  type RespuestaAgente,
  respuestasDelAgente,
  validarIdChatwoot,
} from './respuestas-ia';

/** Conversaciones leídas de Chatwoot a la vez. */
const EN_PARALELO = 4;
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fila de `correcciones_agente` con los nombres de quien marcó y quien atendió. */
interface FilaCorreccion {
  id: string;
  chatwoot_conversacion_id: string | number;
  chatwoot_mensaje_id: string | number;
  chatwoot_bandeja_id: string | number | null;
  respondida_en: Date | string;
  categoria: CategoriaCorreccionIa;
  comentario: string;
  marcada_por: string | null;
  marcada_por_nombre: string | null;
  marcada_en: Date | string;
  atendida_por: string | null;
  atendida_por_nombre: string | null;
  atendida_en: Date | string | null;
}

const COLUMNAS = `c.id, c.chatwoot_conversacion_id, c.chatwoot_mensaje_id, c.chatwoot_bandeja_id, c.respondida_en,
  c.categoria, c.comentario, c.marcada_por, um.nombre_completo AS marcada_por_nombre, c.marcada_en,
  c.atendida_por, ua.nombre_completo AS atendida_por_nombre, c.atendida_en`;
const DESDE = `correcciones_agente c
  LEFT JOIN usuarios um ON um.id = c.marcada_por
  LEFT JOIN usuarios ua ON ua.id = c.atendida_por`;

function iso(valor: Date | string): string {
  return (valor instanceof Date ? valor : new Date(valor)).toISOString();
}

function marcaDe(fila: FilaCorreccion): MarcaRespuestaIaVista {
  return {
    id: fila.id,
    categoria: fila.categoria,
    comentario: fila.comentario,
    marcadaPor: fila.marcada_por_nombre,
    marcadaEn: iso(fila.marcada_en),
    atendidaPor: fila.atendida_por ? fila.atendida_por_nombre : null,
    atendidaEn: fila.atendida_en ? iso(fila.atendida_en) : null,
  };
}

/** Lo que la auditoría guarda de una marca: sin texto de la conversación. */
function paraAuditoria(fila: FilaCorreccion): Record<string, unknown> {
  return {
    conversacion: Number(fila.chatwoot_conversacion_id),
    mensaje: Number(fila.chatwoot_mensaje_id),
    categoria: fila.categoria,
    comentario: fila.comentario,
    marcadaPor: fila.marcada_por,
    marcadaEn: iso(fila.marcada_en),
    atendidaPor: fila.atendida_por,
    atendidaEn: fila.atendida_en ? iso(fila.atendida_en) : null,
  };
}

/**
 * Respuestas de la IA y correcciones.
 *
 * - **Lista:** las conversaciones salen de lo que ya lee el CRM de Chatwoot
 *   (`SincronizadorChatwoot`, en memoria, sin texto); de cada una de la
 *   página se leen sus mensajes de Chatwoot en el momento y se derivan las
 *   respuestas del agente con su pregunta. El texto se devuelve al panel y se
 *   descarta: no se escribe en ninguna tabla ni en la auditoría.
 * - **Marca:** una por respuesta (`UNIQUE (cuenta_id, chatwoot_mensaje_id)`).
 *   Se comprueba en Chatwoot que el mensaje es el primero de una respuesta del
 *   agente en esa conversación; volver a marcar sustituye la anterior y la deja
 *   sin atender. Auditoría con antes y después.
 * - **Cola:** las marcas sin atender. Atender solo deja quién y cuándo: no
 *   cambia el agente (incorporar la corrección al cerebro es un paso humano
 *   aparte).
 *
 * **Búsqueda por cliente**: por nombre o teléfono,
 *   resuelta en el servidor contra los leads, clientes y conversaciones que
 *   ya lee el CRM (`BuscadorClientesIa`), sin guardar nada nuevo. Va por
 *   `POST` para que el término no quede en la URL ni en los registros del
 *   proxy; la auditoría guarda el tipo, nunca el término.
 * **Informe mensual** (E-T31B, escenario 2): marcadas,
 *   atendidas y tiempo hasta atender por mes del negocio, bandeja y categoría,
 *   y su CSV sin textos ni datos personales.
 *
 * Solo la cuenta activa del CRM ve conversaciones: hoy hay un negocio y una
 * cuenta de Chatwoot (misma regla que `CasosConversaciones`).
 */
@Injectable()
export class CasosRespuestasIa {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly sincronizador: SincronizadorChatwoot,
    private readonly lector: LectorChatwoot,
    private readonly buscador: BuscadorClientesIa,
  ) {}

  /** Las respuestas del agente en el rango y con los filtros pedidos, por páginas de conversaciones. */
  async listar(contexto: Contexto, consulta: Record<string, unknown>, ahora: number = Date.now()): Promise<PaginaRespuestasIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    if (consulta['cliente'] !== undefined) {
      // En la URL ya quedaría en los registros: que el panel nunca lo mande así.
      throw new ErrorValidacion('La búsqueda por cliente va en el cuerpo.', [
        { campo: 'cliente', mensaje: 'Usa POST /respuestas-ia/busqueda: el nombre o el teléfono no van en la URL.' },
      ]);
    }
    return this.pagina(contexto, cuentaId, leerFiltros(consulta, ahora), null);
  }

  /**
   * `POST /respuestas-ia/busqueda`: la misma lista, solo con las conversaciones
   * de la persona que coincide con `cliente` (nombre o teléfono). El cuerpo
   * lleva también los filtros y el cursor de la lista.
   */
  async buscar(contexto: Contexto, cuerpo: unknown, ahora: number = Date.now()): Promise<PaginaRespuestasIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
    }
    const consulta = cuerpo as Record<string, unknown>;
    const busqueda = leerBusquedaCliente(consulta['cliente']);
    if (!busqueda) throw new ErrorValidacion('Falta a quién buscar.', [{ campo: 'cliente', mensaje: 'Escribe un nombre o un teléfono.' }]);
    return this.pagina(contexto, cuentaId, leerFiltros(consulta, ahora), busqueda);
  }

  /** Una página de la lista, con o sin búsqueda por cliente. */
  private async pagina(
    contexto: Contexto,
    cuentaId: string,
    filtros: FiltrosRespuestas,
    busqueda: BusquedaCliente | null,
  ): Promise<PaginaRespuestasIa> {
    const sincronizacion = this.sincronizador.estado();
    const vacia: PaginaRespuestasIa = {
      items: [],
      desde: filtros.desde,
      hasta: filtros.hasta,
      siguiente: null,
      conversacionesEnRango: 0,
      conversacionesLeidas: 0,
      conversacionesConError: 0,
      sincronizacion,
      ...(busqueda ? { busqueda: { tipo: busqueda.tipo, conversaciones: 0, truncada: false } } : {}),
    };
    if (!sincronizacion.configurado || !(await this.esCuentaDeChatwoot(cuentaId))) return vacia;

    // Con «marcadas» o «pendientes» basta con las conversaciones que tienen marcas en el rango.
    let conMarcas: Set<number> | null = null;
    if (filtros.marca === 'marcadas' || filtros.marca === 'pendientes') {
      const filas = await this.db.query<{ conversacion: string | number }>(
        `SELECT DISTINCT chatwoot_conversacion_id AS conversacion FROM correcciones_agente
         WHERE cuenta_id = $1 AND respondida_en BETWEEN $2 AND $3 ${filtros.marca === 'pendientes' ? 'AND atendida_en IS NULL' : ''}`,
        [cuentaId, new Date(filtros.inicio), new Date(filtros.fin)],
      );
      conMarcas = new Set(filas.rows.map(f => Number(f.conversacion)));
    }

    const todas = this.sincronizador.todas();
    // Por cliente: solo sus conversaciones. El término no sale del buscador.
    const deCliente: ResultadoBusquedaCliente | null = busqueda ? await this.buscador.buscar(cuentaId, busqueda, todas) : null;

    const candidatas = todas
      .filter(
        c =>
          c.mensajesAgente > 0 &&
          c.ultimaActividad >= filtros.inicio &&
          c.creadaEn <= filtros.fin &&
          (filtros.bandeja === null || c.bandejaId === filtros.bandeja) &&
          (filtros.conversacion === null || c.id === filtros.conversacion) &&
          (filtros.persona === 'todas' || conPersona(c) === (filtros.persona === 'con_persona')) &&
          (conMarcas === null || conMarcas.has(c.id)) &&
          (deCliente === null || deCliente.conversaciones.has(c.id)),
      )
      // Por creación, que no cambia: con la última actividad, una conversación que
      // recibe un mensaje entre una página y la siguiente saltaba el cursor (A-IA).
      .sort((a, b) => antesQue({ clave: a.creadaEn, id: a.id }, { clave: b.creadaEn, id: b.id }));
    const restantes = candidatas.filter(c => despuesDe({ clave: c.creadaEn, id: c.id }, filtros.cursor));
    const pagina = restantes.slice(0, CONVERSACIONES_POR_PAGINA);
    const ultima = pagina[pagina.length - 1];

    const leidas = await this.leerConversaciones(pagina);
    const respuestas: { c: ConversacionDerivada; r: RespuestaAgente }[] = [];
    for (const { c, respuestas: deEsta } of leidas.correctas) {
      for (const r of deEsta) if (r.respondidaEn >= filtros.inicio && r.respondidaEn <= filtros.fin) respuestas.push({ c, r });
    }
    const marcas = await this.marcasDe(cuentaId, respuestas.map(x => x.r.mensajeId));
    const items = respuestas
      .map(({ c, r }) => this.vista(c, r, marcas.get(r.mensajeId) ?? null))
      .filter(item => {
        if (filtros.marca === 'sin_marcar') return item.marca === null;
        if (filtros.marca === 'marcadas') return item.marca !== null;
        if (filtros.marca === 'pendientes') return item.marca !== null && item.marca.atendidaEn === null;
        return true;
      });

    // Consulta auditada: quién, qué filtros y cuánto. Sin texto.
    // De la búsqueda por cliente, solo el tipo: ni el nombre ni el teléfono.
    await this.auditar(contexto, cuentaId, 'respuestas_ia_leidas', 'respuestas_ia', null, null, {
      desde: filtros.desde,
      hasta: filtros.hasta,
      bandeja: filtros.bandeja,
      conversacion: filtros.conversacion,
      persona: filtros.persona,
      marca: filtros.marca,
      cliente: busqueda?.tipo ?? null,
      conversaciones: pagina.map(c => c.id),
      respuestas: items.length,
    });

    return {
      ...vacia,
      items,
      siguiente: restantes.length > pagina.length && ultima ? cursorDe({ clave: ultima.creadaEn, id: ultima.id }) : null,
      conversacionesEnRango: candidatas.length,
      conversacionesLeidas: leidas.correctas.length,
      conversacionesConError: leidas.conError,
      ...(deCliente
        ? { busqueda: { tipo: deCliente.tipo, conversaciones: deCliente.conversaciones.size, truncada: deCliente.truncada } }
        : {}),
    };
  }

  /**
   * Todas las respuestas del agente en una conversación (la cola las abre para ver qué se marcó). `permiso`: en el
   * panel, el del módulo IA; la Dashboard App de Chatwoot pasa el de atender conversaciones
   * (`PERMISO_RESPUESTAS_IA_CHATWOOT`), porque ahí ver y marcar es atención, no configuración.
   */
  async conversacion(
    contexto: Contexto,
    conversacionParam: unknown,
    permiso: CodigoPermiso = PERMISO_IA_GESTIONAR,
  ): Promise<RespuestasConversacionIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, permiso);
    const id = validarIdChatwoot(conversacionParam, 'conversacion');
    const c = await this.conversacionConocida(cuentaId, id);
    if (permiso === PERMISO_RESPUESTAS_IA_CHATWOOT) await exigirConversacionVisible(this.db, contexto, cuentaId, c);
    const respuestas = await this.respuestasDe(c.id);
    const marcas = await this.marcasDe(cuentaId, respuestas.map(r => r.mensajeId));
    // `auditoria.recurso_id` es uuid: el número de la conversación va en `despues`.
    await this.auditar(contexto, cuentaId, 'respuestas_ia_leidas', 'conversacion_chatwoot', null, null, {
      conversacion: c.id,
      respuestas: respuestas.length,
    });
    return {
      conversacion: c.id,
      items: respuestas.map(r => this.vista(c, r, marcas.get(r.mensajeId) ?? null)),
      cuentaChatwoot: this.sincronizador.estado().cuentaChatwoot,
    };
  }

  /**
   * Marca una respuesta para corregir, o sustituye su marca. Comprueba en
   * Chatwoot que `mensajeParam` es el primer mensaje de una respuesta del
   * agente en esa conversación. `permiso`: como en `conversacion`.
   */
  async marcar(
    contexto: Contexto,
    mensajeParam: unknown,
    cuerpo: unknown,
    permiso: CodigoPermiso = PERMISO_IA_GESTIONAR,
  ): Promise<MarcaRespuestaIaVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, permiso);
    const mensajeId = validarIdChatwoot(mensajeParam, 'mensaje');
    const datos = leerMarca(cuerpo);
    const c = await this.conversacionConocida(cuentaId, datos.conversacion);
    if (permiso === PERMISO_RESPUESTAS_IA_CHATWOOT) await exigirConversacionVisible(this.db, contexto, cuentaId, c);
    const respuesta = (await this.respuestasDe(c.id)).find(r => r.mensajeId === mensajeId);
    if (!respuesta) throw new ErrorNoEncontrado('Esa respuesta de la IA no está en la conversación. Vuelve a cargar la lista.');

    const { previa, actual } = await this.db.transaccion(async clienteBd => {
      const leer = async () =>
        (
          await clienteBd.query<FilaCorreccion>(
            `SELECT ${COLUMNAS} FROM ${DESDE} WHERE c.cuenta_id = $1 AND c.chatwoot_mensaje_id = $2 FOR UPDATE OF c`,
            [cuentaId, mensajeId],
          )
        ).rows[0] ?? null;
      let anterior = await leer();
      if (!anterior) {
        // Dos personas marcando a la vez: la segunda no duplica, sustituye (la restricción única decide).
        const insertada = await clienteBd.query(
          `INSERT INTO correcciones_agente (id, cuenta_id, chatwoot_conversacion_id, chatwoot_mensaje_id, chatwoot_bandeja_id,
             respondida_en, categoria, comentario, marcada_por)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (cuenta_id, chatwoot_mensaje_id) DO NOTHING`,
          [randomUUID(), cuentaId, c.id, mensajeId, c.bandejaId, new Date(respuesta.respondidaEn), datos.categoria, datos.comentario, contexto.actor.id],
        );
        if ((insertada.rowCount ?? 0) > 0) return { previa: null, actual: await leer() };
        anterior = await leer();
      }
      await clienteBd.query(
        `UPDATE correcciones_agente
            SET chatwoot_conversacion_id = $3, chatwoot_bandeja_id = $4, respondida_en = $5, categoria = $6, comentario = $7,
                marcada_por = $8, marcada_en = now(), atendida_por = NULL, atendida_en = NULL
          WHERE cuenta_id = $1 AND chatwoot_mensaje_id = $2`,
        [cuentaId, mensajeId, c.id, c.bandejaId, new Date(respuesta.respondidaEn), datos.categoria, datos.comentario, contexto.actor.id],
      );
      return { previa: anterior, actual: await leer() };
    });
    if (!actual) throw new Error('La marca no quedó guardada.');

    await this.auditar(
      contexto,
      cuentaId,
      previa ? 'respuesta_ia_remarcada' : 'respuesta_ia_marcada',
      'correccion_agente',
      actual.id,
      previa ? paraAuditoria(previa) : null,
      paraAuditoria(actual),
    );
    return marcaDe(actual);
  }

  /** La cola de correcciones: pendientes (las más antiguas primero), atendidas o todas. */
  async correcciones(contexto: Contexto, estadoParam: unknown): Promise<ListaCorreccionesIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    const estado = leerEstadoCorrecciones(estadoParam);
    const condicion = estado === 'pendientes' ? 'AND c.atendida_en IS NULL' : estado === 'atendidas' ? 'AND c.atendida_en IS NOT NULL' : '';
    const orden = estado === 'pendientes' ? 'c.marcada_en ASC, c.id' : 'c.marcada_en DESC, c.id';
    const filas = await this.db.query<FilaCorreccion>(
      `SELECT ${COLUMNAS} FROM ${DESDE} WHERE c.cuenta_id = $1 ${condicion} ORDER BY ${orden} LIMIT ${CORRECCIONES_POR_LISTA}`,
      [cuentaId],
    );
    const pendientes = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM correcciones_agente WHERE cuenta_id = $1 AND atendida_en IS NULL`,
      [cuentaId],
    );
    return {
      items: filas.rows.map(fila => this.correccionVista(fila)),
      pendientes: Number(pendientes.rows[0]?.n ?? 0),
      cuentaChatwoot: this.sincronizador.estado().cuentaChatwoot,
    };
  }

  /**
   * Da una corrección por atendida. Idempotente: si ya lo estaba, devuelve
   * cómo está sin tocarla. No cambia el agente.
   */
  async atender(contexto: Contexto, idParam: unknown): Promise<CorreccionIaVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    const id = typeof idParam === 'string' ? idParam.trim() : '';
    if (!ES_UUID.test(id)) throw new ErrorValidacion('Corrección inválida.', [{ campo: 'id', mensaje: 'Identificador inválido.' }]);

    const { previa, actual } = await this.db.transaccion(async clienteBd => {
      const leer = async () =>
        (await clienteBd.query<FilaCorreccion>(`SELECT ${COLUMNAS} FROM ${DESDE} WHERE c.cuenta_id = $1 AND c.id = $2 FOR UPDATE OF c`, [cuentaId, id]))
          .rows[0] ?? null;
      const anterior = await leer();
      if (!anterior) throw new ErrorNoEncontrado('No encontramos esa corrección.');
      if (anterior.atendida_en) return { previa: null, actual: anterior };
      await clienteBd.query(`UPDATE correcciones_agente SET atendida_por = $3, atendida_en = now() WHERE cuenta_id = $1 AND id = $2`, [
        cuentaId,
        id,
        contexto.actor.id,
      ]);
      return { previa: anterior, actual: await leer() };
    });
    if (!actual) throw new Error('La corrección no quedó guardada.');
    if (previa) {
      await this.auditar(contexto, cuentaId, 'correccion_ia_atendida', 'correccion_agente', actual.id, paraAuditoria(previa), paraAuditoria(actual));
    }
    return this.correccionVista(actual);
  }

  //**** Informe mensual (E-T31B, escenario 2) ****//

  /**
   * `GET /respuestas-ia/informe?desde=AAAA-MM&hasta=AAAA-MM&bandeja=<id>`:
   * marcadas, atendidas y tiempo hasta atender por mes del negocio, bandeja y
   * categoría. Solo cifras: lo ve quien ve la cola (`ia:gestionar`), que
   * ya enseña cada marca una a una.
   */
  async informe(contexto: Contexto, consulta: Record<string, unknown>, ahora: number = Date.now()): Promise<InformeCorreccionesIa> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    return this.armarInforme(cuentaId, consulta, ahora);
  }

  /**
   * El mismo informe en CSV (`separador` «,» o «;»). Cada descarga queda en la
   * auditoría con el rango y cuántas filas, como los demás CSV del CRM.
   */
  async informeCsv(contexto: Contexto, consulta: Record<string, unknown>, ahora: number = Date.now()): Promise<InformeCorreccionesIaCsv> {
    const cuentaId = exigirCuenta(contexto);
    await this.exigir(contexto, PERMISO_IA_GESTIONAR);
    const separador = leerSeparadorCsv(consulta['separador']);
    const informe = await this.armarInforme(cuentaId, consulta, ahora);
    const csv = informeCsv(informe, separador);
    await this.auditar(contexto, cuentaId, 'informe_correcciones_ia_exportado', 'correccion_agente', null, null, {
      desde: informe.desde,
      hasta: informe.hasta,
      bandeja: informe.bandeja,
      filas: informe.filas.length,
      marcadas: informe.total.marcadas,
      separador,
    });
    const bandeja = informe.bandeja === null ? '' : `-bandeja-${informe.bandeja}`;
    return { nombre: `correcciones-ia-${informe.desde}-a-${informe.hasta}${bandeja}.csv`, csv };
  }

  private async armarInforme(cuentaId: string, consulta: Record<string, unknown>, ahora: number): Promise<InformeCorreccionesIa> {
    const rango = leerRangoMeses(consulta, ahora);
    const bandeja = leerBandejaInforme(consulta['bandeja']);
    // Solo categoría, bandeja y fechas: ni el comentario ni quién.
    const filas = await this.db.query<{
      categoria: MarcaParaInforme['categoria'];
      chatwoot_bandeja_id: string | number | null;
      marcada_en: Date | string;
      atendida_en: Date | string | null;
    }>(
      `SELECT categoria, chatwoot_bandeja_id, marcada_en, atendida_en FROM correcciones_agente
        WHERE cuenta_id = $1 AND marcada_en >= $2 AND marcada_en < $3 AND ($4::bigint IS NULL OR chatwoot_bandeja_id = $4::bigint)`,
      [cuentaId, new Date(rango.inicio), new Date(rango.finExcluido), bandeja],
    );
    const marcas: MarcaParaInforme[] = filas.rows.map(f => ({
      categoria: f.categoria,
      bandejaId: f.chatwoot_bandeja_id === null ? null : Number(f.chatwoot_bandeja_id),
      marcadaEn: new Date(f.marcada_en).getTime(),
      atendidaEn: f.atendida_en === null ? null : new Date(f.atendida_en).getTime(),
    }));
    return informeMensual(marcas, rango, bandeja, id => this.sincronizador.nombreBandeja(id));
  }

  //****  Apoyo  ****//

  private vista(c: ConversacionDerivada, r: RespuestaAgente, marca: MarcaRespuestaIaVista | null): RespuestaIaVista {
    return {
      conversacion: c.id,
      bandejaId: c.bandejaId,
      bandeja: this.sincronizador.nombreBandeja(c.bandejaId),
      mensajeId: r.mensajeId,
      respondidaEn: new Date(r.respondidaEn).toISOString(),
      pregunta: r.pregunta,
      respuesta: r.respuesta,
      adjuntos: r.adjuntos,
      notas: r.notas,
      conPersona: conPersona(c),
      marca,
    };
  }

  private correccionVista(fila: FilaCorreccion): CorreccionIaVista {
    const bandejaId = fila.chatwoot_bandeja_id === null ? null : Number(fila.chatwoot_bandeja_id);
    return {
      ...marcaDe(fila),
      conversacion: Number(fila.chatwoot_conversacion_id),
      mensajeId: Number(fila.chatwoot_mensaje_id),
      bandejaId,
      bandeja: bandejaId === null ? null : this.sincronizador.nombreBandeja(bandejaId),
      respondidaEn: iso(fila.respondida_en),
    };
  }

  /** Las marcas de esos mensajes, por id de mensaje. */
  private async marcasDe(cuentaId: string, mensajes: readonly number[]): Promise<Map<number, MarcaRespuestaIaVista>> {
    const salida = new Map<number, MarcaRespuestaIaVista>();
    if (mensajes.length === 0) return salida;
    const filas = await this.db.query<FilaCorreccion>(
      `SELECT ${COLUMNAS} FROM ${DESDE} WHERE c.cuenta_id = $1 AND c.chatwoot_mensaje_id = ANY($2::bigint[])`,
      [cuentaId, [...new Set(mensajes)]],
    );
    for (const fila of filas.rows) salida.set(Number(fila.chatwoot_mensaje_id), marcaDe(fila));
    return salida;
  }

  /** La conversación, si el CRM la lee (bandejas de `CHATWOOT_BANDEJAS_CRM`) y es de la cuenta activa. */
  private async conversacionConocida(cuentaId: string, id: number): Promise<ConversacionDerivada> {
    if (!this.lector.configurado()) throw new ErrorReglaNegocio('Chatwoot no está conectado al CRM.');
    const c = (await this.esCuentaDeChatwoot(cuentaId)) ? this.sincronizador.todas().find(d => d.id === id) : undefined;
    if (!c) throw new ErrorNoEncontrado('No encontramos esa conversación entre las que lee el CRM. Vuelve a cargar la lista.');
    return c;
  }

  /** Los mensajes de la conversación, leídos de Chatwoot ahora, y sus respuestas del agente. */
  private async respuestasDe(conversacion: number): Promise<RespuestaAgente[]> {
    const { mensajes } = await this.lector.mensajesDespuesDe(conversacion, 0);
    return respuestasDelAgente(mensajes as MensajeConAdjuntos[]);
  }

  /** Lee las conversaciones de la página; la que falle se cuenta y no tumba las demás. */
  private async leerConversaciones(
    pagina: readonly ConversacionDerivada[],
  ): Promise<{ correctas: { c: ConversacionDerivada; respuestas: RespuestaAgente[] }[]; conError: number }> {
    const resultados: ({ c: ConversacionDerivada; respuestas: RespuestaAgente[] } | null)[] = new Array(pagina.length).fill(null);
    let siguiente = 0;
    let conError = 0;
    const hilos = Array.from({ length: Math.min(EN_PARALELO, pagina.length) }, async () => {
      while (siguiente < pagina.length) {
        const indice = siguiente++;
        const c = pagina[indice] as ConversacionDerivada;
        try {
          resultados[indice] = { c, respuestas: await this.respuestasDe(c.id) };
        } catch {
          conError += 1;
        }
      }
    });
    await Promise.all(hilos);
    return { correctas: resultados.filter((r): r is { c: ConversacionDerivada; respuestas: RespuestaAgente[] } => r !== null), conError };
  }

  /**
   * ¿La cuenta del CRM es la de Chatwoot? Hoy, la primera activa (un negocio, una
   * cuenta). Pública para la Dashboard App (,
   * `casos-respuestas-ia-chatwoot.ts`): la regla vive aquí y no se repite.
   */
  async esCuentaDeChatwoot(cuentaId: string): Promise<boolean> {
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    return fila.rows[0]?.id === cuentaId;
  }

  private async exigir(contexto: Contexto, permiso: CodigoPermiso): Promise<void> {
    if (!(await puedeEfectivo(this.db, contexto, permiso))) throw new ErrorProhibido();
  }

  private auditar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recurso: string,
    recursoId: string | null,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    return this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso, recursoId, antes, despues, solicitudId: contexto.solicitudId });
  }
}
