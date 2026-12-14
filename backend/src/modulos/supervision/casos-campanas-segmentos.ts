import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  DefinicionSegmento,
  EtapasExcluidasVista,
  ListaGuardada,
  ResumenListaCampana,
  LeadElegible,
  NivelLead,
  OpcionesSegmentacion,
  PersonaMuestra,
  SegmentoCampanaVista,
  VistaPreviaSegmento,
} from '../../comun/contratos';
import { TAMANO_MUESTRA } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import {
  calcularExclusiones,
  clavePersona,
  contarMotivos,
  etapasExcluidasDe,
  etapasPorDefecto,
  excluidaPorDefecto,
  leerEtapasDeCuenta,
} from './campanas-exclusiones';
import {
  definicionGuardada,
  EvaluadorSegmentos,
  LECTURA_CONVERSACIONES_CAMPANAS,
  lecturaDesde,
  leerDefinicion,
  ORIGENES_LEAD,
  type LecturaConversaciones,
} from './campanas-segmentos';
// público desde una lista que sube el negocio.
import { cifrasDe, cruzarLista, leerLista, PREFIJO_CAMPANA_LISTA } from './campanas-lista';

const ES_VIOLACION_UNICA = (error: unknown) => (error as { code?: string } | null)?.code === '23505';
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marca de los datos inventados: van con ella en el nombre. */
export const MARCA_EJEMPLO = '[EJEMPLO]';

/** Leads como máximo en la lista para elegir a mano. */
const MAXIMO_ELEGIBLES = 300;

/**
 * Segmentos de las campañas y exclusión por etapa.
 *
 * - Ver qué se puede filtrar (`opciones`) y los leads para elegir a mano.
 * - Ver el conteo y una muestra ANTES de guardar (`vistaPrevia`): «Antes de
 *   guardar, se ve el conteo y una muestra (sin datos de más)». La muestra
 *   lleva solo el primer nombre, la temperatura y la etapa: nada de teléfono.
 * - Guardar un segmento y listarlos.
 * Ver y cambiar las etapas que excluye una campaña. Cambiarlas en una
 *   campaña ya preparada la devuelve a borrador: quien aprueba tiene que ver
 *   el alcance con las etapas nuevas.
 */
@Injectable()
export class CasosCampanasSegmentos {
  private readonly lectura: LecturaConversaciones;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
    @Optional() @Inject(SincronizadorChatwoot) sincronizador?: SincronizadorChatwoot | null,
    @Optional() @Inject(LECTURA_CONVERSACIONES_CAMPANAS) lectura?: LecturaConversaciones | null,
    // el hash de búsqueda del teléfono (el mismo de leads y clientes) para cruzar y crear las personas de una lista.
    @Optional() @Inject(SelladorBusqueda) private readonly sellador?: Pick<SelladorBusqueda, 'hash'> | null,
  ) {
    this.lectura = lectura ?? lecturaDesde(sincronizador);
  }

  async opciones(contexto: Contexto): Promise<OpcionesSegmentacion> {
    const cuentaId = exigirCuenta(contexto);
    const servicios = await this.db.query<{ id: string; nombre: string; categoria: string }>(
      `SELECT id, nombre, categoria FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo ORDER BY categoria, nombre`,
      [cuentaId],
    );
    const pipelines = await this.db.query<{ id: string; nombre: string; tipo_persona: 'lead' | 'cliente'; activo: boolean }>(
      `SELECT id, nombre, tipo_persona, activo FROM pipelines WHERE cuenta_id = $1 ORDER BY orden, nombre`,
      [cuentaId],
    );
    const etapas = await this.db.query<{ id: string; pipeline_id: string; nombre: string; provisional: boolean }>(
      `SELECT e.id, e.pipeline_id, e.nombre, e.provisional FROM pipeline_etapas e
       JOIN pipelines p ON p.id = e.pipeline_id WHERE p.cuenta_id = $1 ORDER BY e.orden`,
      [cuentaId],
    );
    const disponible = this.lectura.disponible();
    const etiquetas = disponible
      ? [...new Set(this.lectura.conversaciones().flatMap(c => c.etiquetas))].sort((a, b) => a.localeCompare(b, 'es'))
      : [];
    return {
      temperaturas: ['frio', 'tibio', 'caliente'],
      origenes: [...ORIGENES_LEAD],
      servicios: servicios.rows,
      categorias: [...new Set(servicios.rows.map(p => p.categoria))],
      pipelines: pipelines.rows.map(p => ({
        id: p.id,
        nombre: p.nombre,
        tipoPersona: p.tipo_persona,
        activo: p.activo,
        etapas: etapas.rows.filter(e => e.pipeline_id === p.id).map(e => ({ id: e.id, nombre: e.nombre, provisional: e.provisional })),
      })),
      etiquetas,
      etiquetasDisponibles: disponible,
    };
  }

  /** Leads para la selección manual (los más recientes primero). `buscar` filtra por nombre, sin tildes. */
  async leadsElegibles(contexto: Contexto, buscar?: string): Promise<{ items: LeadElegible[]; limite: number }> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<{
      id: string;
      nombre_cifrado: string;
      utm_origen: string;
      creado_en: Date | string;
      cliente_id: string | null;
      nivel: NivelLead | null;
    }>(
      `SELECT l.id, l.nombre_cifrado, l.utm_origen, l.creado_en, l.cliente_id, s.nivel
       FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
       WHERE l.cuenta_id = $1 AND NOT l.es_demo
       ORDER BY l.creado_en DESC, l.id`,
      [cuentaId],
    );
    const texto = normalizar(buscar ?? '');
    const items: LeadElegible[] = [];
    for (const fila of filas.rows) {
      const nombre = this.cifrador.descifrar(fila.nombre_cifrado);
      if (texto && !normalizar(nombre).includes(texto)) continue;
      items.push({
        id: fila.id,
        nombre,
        temperatura: fila.nivel,
        origen: fila.utm_origen,
        creadoEn: new Date(fila.creado_en).toISOString(),
        convertido: fila.cliente_id !== null,
      });
      if (items.length >= MAXIMO_ELEGIBLES) break;
    }
    return { items, limite: MAXIMO_ELEGIBLES };
  }

  async listarSegmentos(contexto: Contexto): Promise<{ items: SegmentoCampanaVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<{
      id: string;
      nombre: string;
      descripcion: string | null;
      creado_en: Date | string;
      autor: string | null;
      campanas: number;
    }>(
      `SELECT s.id, s.nombre, s.descripcion, s.creado_en, u.nombre_completo AS autor,
              (SELECT count(*)::int FROM campanas c WHERE c.segmento_guardado_id = s.id) AS campanas
       FROM segmentos_campana s LEFT JOIN usuarios u ON u.id = s.creado_por
       WHERE s.cuenta_id = $1 ORDER BY s.creado_en DESC, s.id`,
      [cuentaId],
    );
    const items: SegmentoCampanaVista[] = [];
    for (const fila of filas.rows) {
      items.push({
        id: fila.id,
        nombre: fila.nombre,
        descripcion: fila.descripcion,
        definicion: await definicionGuardada(this.db, cuentaId, fila.id),
        creadoPor: fila.autor,
        creadoEn: new Date(fila.creado_en).toISOString(),
        campanas: fila.campanas,
        esEjemplo: fila.nombre.includes(MARCA_EJEMPLO),
      });
    }
    return { items };
  }

  async guardarSegmento(contexto: Contexto, cuerpo: unknown): Promise<SegmentoCampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const nombre = typeof origen.nombre === 'string' ? origen.nombre.trim() : '';
    const descripcion = typeof origen.descripcion === 'string' && origen.descripcion.trim() ? origen.descripcion.trim() : null;
    const detalles: { campo: string; mensaje: string }[] = [];
    if (nombre.length < 3 || nombre.length > 120) detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres.' });
    // La marca de ejemplo es de los datos inventados del cierre: una persona no la usa.
    if (nombre.includes(MARCA_EJEMPLO)) detalles.push({ campo: 'nombre', mensaje: `«${MARCA_EJEMPLO}» está reservado para los datos de ejemplo.` });
    if (descripcion && descripcion.length > 300) detalles.push({ campo: 'descripcion', mensaje: 'Hasta 300 caracteres.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el segmento.', detalles);

    const definicion = leerDefinicion(origen.definicion);
    await new EvaluadorSegmentos(this.db, this.lectura).validar(cuentaId, definicion);

    const id = randomUUID();
    try {
      await this.db.transaccion(async clienteBd => {
        await clienteBd.query(
          `INSERT INTO segmentos_campana (id, cuenta_id, nombre, descripcion, modo, definicion, creado_por)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
          [id, cuentaId, nombre, descripcion, definicion.modo, JSON.stringify(sinModo(definicion)), contexto.actor.id],
        );
        if (definicion.modo === 'manual') {
          for (const leadId of definicion.leadIds) {
            await clienteBd.query(`INSERT INTO segmentos_campana_leads (segmento_id, cuenta_id, lead_id) VALUES ($1, $2, $3)`, [id, cuentaId, leadId]);
          }
        }
      });
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay un segmento con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'segmento_campana_creado',
      recurso: 'segmento_campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      // Solo la forma: los ids de los leads elegidos no van a la auditoría.
      despues: { nombre, modo: definicion.modo, leads: definicion.modo === 'manual' ? definicion.leadIds.length : undefined },
    });

    const guardado = (await this.listarSegmentos(contexto)).items.find(s => s.id === id);
    if (!guardado) throw new ErrorNoEncontrado('No encontramos el segmento recién guardado.');
    return guardado;
  }

  /**
   * Conteo y muestra de un segmento sin guardarlo. Las exclusiones son las
   * mismas que al preparar la campaña: las de siempre y las de con
   * `etapasExcluidas` (o las de por defecto).
   */
  async vistaPrevia(contexto: Contexto, cuerpo: unknown): Promise<VistaPreviaSegmento> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const definicion = origen.segmentoId !== undefined ? await this.definicionPorId(cuentaId, origen.segmentoId) : leerDefinicion(origen.definicion);
    const segmentoId = origen.segmentoId !== undefined ? String(origen.segmentoId) : undefined;
    const evaluador = new EvaluadorSegmentos(this.db, this.lectura);
    await evaluador.validar(cuentaId, definicion);

    let etapas: string[];
    if (origen.etapasExcluidas === undefined || origen.etapasExcluidas === null) {
      etapas = await etapasPorDefecto(this.db, cuentaId);
    } else {
      const detalles: { campo: string; mensaje: string }[] = [];
      etapas = await leerEtapasDeCuenta(this.db, cuentaId, origen.etapasExcluidas, detalles);
      if (detalles.length > 0) throw new ErrorValidacion('Revisa las etapas excluidas.', detalles);
    }

    const { personas, avisos } = await evaluador.personas(cuentaId, definicion, segmentoId);
    const motivos = await calcularExclusiones(this.db, cuentaId, personas, etapas);
    const excluidos = personas.filter(p => (motivos.get(clavePersona(p)) ?? []).length > 0).length;
    return {
      total: personas.length,
      destinatarios: personas.length - excluidos,
      excluidos,
      porMotivo: contarMotivos(motivos.values()),
      muestra: await this.muestra(cuentaId, personas.slice(0, TAMANO_MUESTRA), motivos),
      avisos,
    };
  }

  /**
   * revisa una lista sin guardar nada: cuántas filas, cuáles no valen
   * (por línea), cuántas repetidas, cuántas ya están en el CRM y cuántas se
   * crearían. Sin teléfonos ni nombres en la respuesta.
   */
  async revisarLista(contexto: Contexto, cuerpo: unknown): Promise<ResumenListaCampana> {
    const cuentaId = exigirCuenta(contexto);
    const lista = leerLista(objeto(cuerpo).contenido);
    const dependencias = { db: this.db, cifrador: this.cifrador, sellador: this.selladorExigido() };
    return (await cruzarLista(dependencias, cuentaId, lista, { crear: false, etiqueta: '' })).resumen;
  }

  /**
   * guarda una lista como segmento: revisa el archivo, crea como leads
   * los números que no estaban (origen «Otro», campaña «Lista: <nombre>») y
   * guarda las personas en el orden del archivo. Todo en una transacción: si
   * algo falla, no queda ni el segmento ni los leads. Las exclusiones se
   * aplican después, al preparar la campaña, como a cualquier público.
   */
  async guardarLista(contexto: Contexto, cuerpo: unknown): Promise<ListaGuardada> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const nombre = typeof origen.nombre === 'string' ? origen.nombre.trim() : '';
    const descripcion = typeof origen.descripcion === 'string' && origen.descripcion.trim() ? origen.descripcion.trim() : null;
    const detalles: { campo: string; mensaje: string }[] = [];
    if (nombre.length < 3 || nombre.length > 120) detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres.' });
    if (nombre.includes(MARCA_EJEMPLO)) detalles.push({ campo: 'nombre', mensaje: `«${MARCA_EJEMPLO}» está reservado para los datos de ejemplo.` });
    if (descripcion && descripcion.length > 300) detalles.push({ campo: 'descripcion', mensaje: 'Hasta 300 caracteres.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la lista.', detalles);
    const lista = leerLista(origen.contenido);
    if (lista.validas.length === 0) {
      throw new ErrorValidacion('La lista no tiene ningún celular colombiano válido.', [{ campo: 'contenido', mensaje: 'Revisa la columna del teléfono.' }]);
    }
    const sellador = this.selladorExigido();

    const id = randomUUID();
    let resumen: ResumenListaCampana;
    try {
      resumen = await this.db.transaccion(async clienteBd => {
        const existe = await clienteBd.query(`SELECT 1 FROM segmentos_campana WHERE cuenta_id = $1 AND lower(nombre) = lower($2)`, [cuentaId, nombre]);
        if (existe.rows.length > 0) throw new ErrorConflicto('Ya hay un segmento con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
        const cruce = await cruzarLista({ db: clienteBd, cifrador: this.cifrador, sellador }, cuentaId, lista, { crear: true, etiqueta: `${PREFIJO_CAMPANA_LISTA}${nombre}` });
        await clienteBd.query(
          `INSERT INTO segmentos_campana (id, cuenta_id, nombre, descripcion, modo, definicion, creado_por)
           VALUES ($1, $2, $3, $4, 'lista', $5::jsonb, $6)`,
          [id, cuentaId, nombre, descripcion, JSON.stringify({ lista: cifrasDe(cruce.resumen) }), contexto.actor.id],
        );
        for (const persona of cruce.personas) {
          await clienteBd.query(
            `INSERT INTO segmentos_campana_personas (segmento_id, cuenta_id, lead_id, cliente_id, linea) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING`,
            [id, cuentaId, persona.tipo === 'lead' ? persona.id : null, persona.tipo === 'cliente' ? persona.id : null, persona.linea],
          );
        }
        return cruce.resumen;
      });
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay un segmento con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }

    // Solo cifras: ni teléfonos, ni nombres, ni ids de las personas (como la selección manual).
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'segmento_campana_lista_cargada',
      recurso: 'segmento_campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { nombre, modo: 'lista', ...cifrasDe(resumen), sinNombre: resumen.sinNombre },
    });

    const segmento = (await this.listarSegmentos(contexto)).items.find(s => s.id === id);
    if (!segmento) throw new ErrorNoEncontrado('No encontramos el segmento recién guardado.');
    return { segmento, resumen };
  }

  private selladorExigido(): Pick<SelladorBusqueda, 'hash'> {
    if (!this.sellador) throw new ErrorReglaNegocio('La carga de listas no está disponible en este proceso.');
    return this.sellador;
  }

  /** Las etapas de la cuenta, con cuáles excluye la campaña y cuáles excluye la regla por defecto. */
  async etapasExcluidas(contexto: Contexto, campanaId: string): Promise<EtapasExcluidasVista> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.campana(cuentaId, campanaId);
    const excluidas = new Set(await etapasExcluidasDe(this.db, cuentaId, campana));
    const etapas = await this.db.query<{ id: string; nombre: string; pipeline_id: string; pipeline_nombre: string; provisional: boolean }>(
      `SELECT e.id, e.nombre, e.pipeline_id, p.nombre AS pipeline_nombre, e.provisional
       FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
       WHERE p.cuenta_id = $1 ORDER BY p.orden, p.nombre, e.orden`,
      [cuentaId],
    );
    return {
      propia: campana.exclusion_etapas_propia,
      etapas: etapas.rows.map(e => ({
        id: e.id,
        nombre: e.nombre,
        pipelineId: e.pipeline_id,
        pipelineNombre: e.pipeline_nombre,
        provisional: e.provisional,
        porDefecto: excluidaPorDefecto(e.nombre),
        excluida: excluidas.has(e.id),
      })),
    };
  }

  /**
   * Cambia las etapas que excluye una campaña: `{ etapaIds: [...] }` (puede
   * ser vacía) o `{ porDefecto: true }`. Solo en borrador o en revisión; si
   * estaba en revisión vuelve a borrador y hay que prepararla otra vez.
   */
  async cambiarEtapasExcluidas(contexto: Contexto, campanaId: string, cuerpo: unknown): Promise<EtapasExcluidasVista> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.campana(cuentaId, campanaId);
    if (campana.estado !== 'borrador' && campana.estado !== 'en_revision') {
      throw new ErrorReglaNegocio('Las etapas excluidas solo se cambian antes de aprobar la campaña.');
    }
    const origen = objeto(cuerpo);
    const porDefecto = origen.porDefecto === true;
    const detalles: { campo: string; mensaje: string }[] = [];
    const etapaIds = porDefecto ? [] : await leerEtapasDeCuenta(this.db, cuentaId, origen.etapaIds, detalles);
    if (detalles.length > 0) throw new ErrorValidacion('Revisa las etapas excluidas.', detalles);

    const antes = await etapasExcluidasDe(this.db, cuentaId, campana);
    await this.db.transaccion(async clienteBd => {
      await clienteBd.query(`DELETE FROM campanas_etapas_excluidas WHERE campana_id = $1`, [campanaId]);
      for (const etapaId of etapaIds) {
        await clienteBd.query(`INSERT INTO campanas_etapas_excluidas (campana_id, etapa_id) VALUES ($1, $2)`, [campanaId, etapaId]);
      }
      await clienteBd.query(`UPDATE campanas SET exclusion_etapas_propia = $2 WHERE id = $1`, [campanaId, !porDefecto]);
      if (campana.estado === 'en_revision') {
        // El alcance que vería quien aprueba ya no es este: se vuelve a preparar.
        await clienteBd.query(`DELETE FROM envios_campana WHERE campana_id = $1`, [campanaId]);
        await clienteBd.query(
          `UPDATE campanas SET estado = 'borrador', destinatarios = 0, excluidos_por_control = 0, preparada_en = NULL WHERE id = $1`,
          [campanaId],
        );
      }
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_etapas_excluidas',
      recurso: 'campana',
      recursoId: campanaId,
      solicitudId: contexto.solicitudId,
      antes: { etapas: antes, propia: campana.exclusion_etapas_propia, estado: campana.estado },
      despues: { etapas: porDefecto ? 'por_defecto' : etapaIds, estado: 'borrador' },
    });
    return this.etapasExcluidas(contexto, campanaId);
  }

  private async definicionPorId(cuentaId: string, segmentoId: unknown): Promise<DefinicionSegmento> {
    if (typeof segmentoId !== 'string' || !ES_UUID.test(segmentoId)) {
      throw new ErrorValidacion('Elige un segmento.', [{ campo: 'segmentoId', mensaje: 'Un segmento guardado.' }]);
    }
    return definicionGuardada(this.db, cuentaId, segmentoId);
  }

  private async campana(cuentaId: string, campanaId: string): Promise<{ id: string; estado: string; exclusion_etapas_propia: boolean }> {
    if (!ES_UUID.test(campanaId)) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    const fila = (
      await this.db.query<{ id: string; estado: string; exclusion_etapas_propia: boolean; es_demo: boolean }>(
        `SELECT id, estado, exclusion_etapas_propia, es_demo FROM campanas WHERE id = $1 AND cuenta_id = $2`,
        [campanaId, cuentaId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    return fila;
  }

  /** La muestra: primer nombre, temperatura y etapa. Sin teléfono ni documento. */
  private async muestra(
    cuentaId: string,
    personas: { tipo: 'lead' | 'cliente'; id: string }[],
    motivos: Map<string, PersonaMuestra['motivos']>,
  ): Promise<PersonaMuestra[]> {
    const leadIds = personas.filter(p => p.tipo === 'lead').map(p => p.id);
    const clienteIds = personas.filter(p => p.tipo === 'cliente').map(p => p.id);
    const leads = leadIds.length
      ? await this.db.query<{ id: string; nombre_cifrado: string; nivel: NivelLead | null }>(
          `SELECT l.id, l.nombre_cifrado, s.nivel FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
           WHERE l.cuenta_id = $1 AND l.id = ANY($2::uuid[])`,
          [cuentaId, leadIds],
        )
      : { rows: [] };
    const clientes = clienteIds.length
      ? await this.db.query<{ id: string; nombres_cifrado: string }>(
          `SELECT id, nombres_cifrado FROM clientes WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
          [cuentaId, clienteIds],
        )
      : { rows: [] };
    const posiciones = await this.db.query<{ lead_id: string | null; cliente_id: string | null; pipeline: string; etapa: string }>(
      `SELECT pos.lead_id, pos.cliente_id, p.nombre AS pipeline, e.nombre AS etapa
       FROM pipeline_posiciones pos JOIN pipelines p ON p.id = pos.pipeline_id JOIN pipeline_etapas e ON e.id = pos.etapa_id
       WHERE pos.cuenta_id = $1 AND (pos.lead_id = ANY($2::uuid[]) OR pos.cliente_id = ANY($3::uuid[]))`,
      [cuentaId, leadIds, clienteIds],
    );
    const etapaDe = new Map<string, string>();
    for (const pos of posiciones.rows) {
      etapaDe.set(pos.lead_id ? `lead:${pos.lead_id}` : `cliente:${pos.cliente_id}`, `${pos.pipeline} · ${pos.etapa}`);
    }
    const lead = new Map(leads.rows.map(l => [l.id, l]));
    const cliente = new Map(clientes.rows.map(p => [p.id, p]));
    return personas.map(persona => {
      const claves = motivos.get(clavePersona(persona)) ?? [];
      const cifrado = persona.tipo === 'lead' ? lead.get(persona.id)?.nombre_cifrado : cliente.get(persona.id)?.nombres_cifrado;
      return {
        tipo: persona.tipo,
        id: persona.id,
        nombre: cifrado ? primerNombre(this.cifrador.descifrar(cifrado)) : '—',
        temperatura: persona.tipo === 'lead' ? (lead.get(persona.id)?.nivel ?? null) : null,
        etapa: etapaDe.get(clavePersona(persona)) ?? null,
        excluida: claves.length > 0,
        motivos: claves,
      };
    });
  }
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  return cuerpo as Record<string, unknown>;
}

function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function primerNombre(nombre: string): string {
  return nombre.trim().split(/\s+/)[0] ?? '—';
}

/** Lo que se guarda en `definicion`: sin el modo (va en su columna) y sin los leads (van en su tabla). */
function sinModo(definicion: DefinicionSegmento): Record<string, unknown> {
  if (definicion.modo === 'filtros') return { filtros: definicion.filtros };
  if (definicion.modo === 'pipeline') return { pipeline: definicion.pipeline };
  if (definicion.modo === 'lista') return { lista: definicion.lista };
  return {};
}
