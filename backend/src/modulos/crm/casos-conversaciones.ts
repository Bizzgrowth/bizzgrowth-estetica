import { instanteEnZona } from '../../nucleo/zona';
import { Injectable } from '@nestjs/common';
import {
  ESTADOS_LEAD,
  ETAPAS_EMBUDO,
  filtrarLeads,
  hoyEnBogota,
  leerConsultaLeads,
  type LeadFiltrable,
  type PaginaLeads,
  QUIENES_RESPONDEN,
  type Canal,
  type CifraTablero,
  type ConversacionesPersonaVista,
  type ConversacionVista,
  type EstadoLead,
  type EstadoSincronizacionVista,
  type EtapaEmbudo,
  type ListaConSincronizacion,
  type ListaLeadsConSincronizacion,
  type QuienResponde,
  type ResumenConversacionesVista,
  type TableroWhatsappVista,
  type TotalesLeads,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoDeRuta, exigirVisible, filtroPropios, idsVisibles, leadPropio, type Ambito } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { visibleSql } from '../pipeline-asesoras/visibilidad-equipos';
import {
  alcanzo,
  type ConversacionDerivada,
  diaBogota,
  etapaDe,
  masAvanzada,
  percentil,
  respondeDe,
  segundosEntre,
  tratamientoDe,
  tratamientosOrdenados,
} from './conversaciones-derivadas';
import { conversacionesDePersona, indiceDeConversaciones, indiceVacio, lineasDeConversaciones, type IndiceConversaciones } from './lineas-de-persona';
import { minutosMemoriaBusqueda } from './memoria-busqueda';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/** Tope de personas por lista: la de leads del CRM devolvía 20 sin paginar (A-estado ). */
const TOPE_PERSONAS = 1000;
/**
 * tope de la lista de Leads. Era {@link TOPE_PERSONAS} (1.000) y producción ya tenía 2.844 leads:
 * los contadores decían «Todos 1000» y los 1.844 más viejos no salían ni en la búsqueda (el nombre va cifrado: se
 * filtra en el navegador). Con 1.000 leads la respuesta pesa ~450 kB y tarda ~70 ms en local; 5.000 cubre producción
 * con holgura. Si se llega al tope, los contadores siguen siendo los reales (`totales`, un `COUNT`) y el panel avisa
 * de que la lista va cortada; el paso siguiente sería paginar en el servidor.
 */
export const TOPE_LEADS_LISTA = 5000;
const DIAS_TABLERO_MAX = 180;
/**
 * tras cuánto sin pedir la lista se suelta lo descifrado de los leads de una cuenta (nombre y teléfono para
 * buscar). 15 min: una asesora que vuelve a Leads no paga el descifrado entero cada vez; la API que nadie mira no guarda
 * datos de personas en claro.
 */
const TEXTOS_INACTIVIDAD_MS = 15 * 60_000; // por defecto; lo manda `CRM_BUSQUEDA_MEMORIA_MIN` (memoria-busqueda.ts)

/** lo descifrado de un lead y el `actualizado_en` con el que se descifró. */
interface TextoLead {
  en: number;
  nombre: string;
  telefono: string;
  notas: string | null;
}

/** lo que la lista de Leads lee de cada lead (sin los campos cifrados ni las notas). */
interface FilaLeadLista {
  id: string;
  actualizado_en: Date;
  telefono_hash: string;
  canal: Canal;
  estado: EstadoLead;
  cliente_id: string | null;
  utm_origen: string;
  utm_campana: string | null;
  creado_en: Date;
  asignado_a: string | null;
  servicio_interes_id: string | null;
  etapa_id: string | null;
}

/**
 * lo que la lista de Leads guarda por cuenta entre peticiones (ver `paginaLeads`): las filas con su huella, el
 * resumen de WhatsApp de cada lead con la clave con que se calculó, y lo descifrado.
 */
interface CacheListaLeads {
  huella: string;
  filas: FilaLeadLista[];
  claveResumenes: string;
  resumenes: Map<string, ResumenConversacionesVista | null>;
  textos: Map<string, TextoLead>;
  soltar: NodeJS.Timeout | null;
}

/** Lo que el CRM sabe de una persona y adelanta su etapa: tiene cita (`cita`) o un pago en curso (`pago`). */
type SenalesCrm = Map<string, EtapaEmbudo>;

/** Claves para buscar conversaciones (`lineas-de-persona.ts`, la regla única). */
type Indice = IndiceConversaciones;

/**
 * Leads, clientes y tablero con las conversaciones reales de WhatsApp
 * (frente A, demo).
 *
 * Una conversación pertenece a una persona si el agente la enlazó (atributo
 * `ficha_crm`) o si el hash de su teléfono es el de la persona, que es como
 * el agente la identifica al pedir el contexto al CRM.
 *
 * Solo la cuenta activa del CRM ve las conversaciones: hoy hay un negocio y una
 * cuenta de Chatwoot, la misma regla que usa la API interna del agente.
 */
@Injectable()
export class CasosConversaciones {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
    private readonly sincronizador: SincronizadorChatwoot,
  ) {}

  estado(): EstadoSincronizacionVista {
    return this.sincronizador.estado();
  }

  /**
   * Los leads de la cuenta que ve quien pregunta (con ámbito «propios», los suyos y los sin asesora: `ambito-propios.ts`;
   * hasta {@link TOPE_LEADS_LISTA}, los más recientes), con el resumen de sus conversaciones y su etapa del
   * pipeline. La etapa sale en la MISMA consulta (un `LEFT JOIN`, nunca una consulta por lead) para todo el que ve Leads:
   * es un dato del módulo, no un permiso aparte (un permiso por módulo). Se ven las etapas de los pipelines
   * activos: todos, para quien ve Leads con ámbito «todos» (la jefatura); los que ve por su equipo (`visibleSql`), para
   * quien lo ve con «propios». Lo decide el ámbito de Leads, no el permiso de otro módulo (080). De los demás sale
   * `null`, sin decir cuál es.
   *
   * `totales` cuenta en la base los mismos leads por estado, sin tope: son los números de los
   * filtros de estado aunque la lista llegue cortada. `tope` solo lo cambian las pruebas.
   */
  async leads(contexto: Contexto, tope = TOPE_LEADS_LISTA): Promise<ListaLeadsConSincronizacion> {
    const cuentaId = exigirCuenta(contexto);
    const todos = (await ambitoDeRuta(this.db, contexto, ['lead:leer'])) === 'todos';
    const visible = todos ? 'pl.activo' : `pl.activo AND ${visibleSql('pl', '$2')}`;
    const filas = await this.db.query<{
      id: string; nombre_cifrado: string; telefono_cifrado: string; telefono_hash: string; canal: Canal; estado: EstadoLead;
      cliente_id: string | null; notas: string | null; utm_origen: string; utm_campana: string | null; creado_en: Date;
      pipeline_id: string | null; pipeline_nombre: string | null; etapa_id: string | null; etapa_nombre: string | null; etapa_color: string | null;
      asignado_a: string | null; asesora_nombre: string | null; servicio_interes_id: string | null;
    }>(
      `SELECT l.id, l.nombre_cifrado, l.telefono_cifrado, l.telefono_hash, l.canal, l.estado, l.cliente_id, l.notas,
              l.utm_origen, l.utm_campana, l.creado_en,
              pl.id AS pipeline_id, pl.nombre AS pipeline_nombre, pe.id AS etapa_id, pe.nombre AS etapa_nombre, pe.color AS etapa_color,
              l.asignado_a, u.nombre_completo AS asesora_nombre, l.servicio_interes_id
       FROM leads l
       LEFT JOIN usuarios u ON u.id = l.asignado_a
       LEFT JOIN pipeline_posiciones pp ON pp.cuenta_id = l.cuenta_id AND pp.lead_id = l.id
       LEFT JOIN pipelines pl ON pl.id = pp.pipeline_id AND pl.cuenta_id = pp.cuenta_id AND ${visible}
       LEFT JOIN pipeline_etapas pe ON pe.id = pp.etapa_id AND pe.pipeline_id = pl.id
       WHERE l.cuenta_id = $1${filtroPropios('lead', todos ? 'todos' : 'propios', 'l', '$1', '$2::uuid')}
       ORDER BY l.creado_en DESC, l.id DESC LIMIT ${Math.max(1, Math.trunc(tope))}`,
      [cuentaId, contexto.actor.id],
    );
    const totales = await this.totalesLeads(cuentaId, todos ? 'todos' : 'propios', contexto.actor.id);
    const { indice, senales } = await this.preparar(cuentaId);
    return {
      items: filas.rows.map(fila => ({
        id: fila.id,
        nombre: this.cifrador.descifrar(fila.nombre_cifrado),
        telefono: this.cifrador.descifrar(fila.telefono_cifrado),
        canal: fila.canal,
        estado: fila.estado,
        clienteId: fila.cliente_id,
        notas: fila.notas,
        utmOrigen: fila.utm_origen,
        utmCampana: fila.utm_campana,
        creadoEn: fila.creado_en.toISOString(),
        // la asesora (con conversación, la de Chatwoot) y el servicio de interés.
        asignadoA: fila.asignado_a ? { id: fila.asignado_a, nombre: fila.asesora_nombre ?? 'Usuario retirado' } : null,
        servicioInteresId: fila.servicio_interes_id,
        conversacion: this.resumen(this.deLaPersona(indice, [fila.id], fila.telefono_hash), senales),
        // Las cinco columnas son NOT NULL en su tabla: o llegan todas (posición visible) o ninguna.
        pipeline:
          fila.pipeline_id && fila.pipeline_nombre && fila.etapa_id && fila.etapa_nombre && fila.etapa_color
            ? {
                pipelineId: fila.pipeline_id,
                pipelineNombre: fila.pipeline_nombre,
                etapaId: fila.etapa_id,
                etapaNombre: fila.etapa_nombre,
                color: fila.etapa_color,
              }
            : null,
      })),
      sincronizacion: this.estado(),
      totales,
    };
  }

  /**
   * una página de la lista de Leads, filtrada, contada y ordenada aquí (`filtrarLeads` de los contratos:
   * las reglas que el panel aplicaba en el navegador, sin cambios). Lo que el panel necesita y nada más: 12 leads, los
   * números de las pestañas, las opciones de los selectores (de todos los leads) y los totales de la base.
   *
   * Cómo sale barato con 20.000 leads:
   *  - lo que filtra de TODOS los leads (sin los campos cifrados ni las notas) se guarda con una huella: la cuenta y la
   *    suma de un hash de (id, `actualizado_en`, etapa) de cada lead, que la base calcula sin mandar filas (~18 ms con
   *    20.000; traer las filas, ~100). Cualquier alta, baja, cambio del lead (el disparador `leads_touch` mueve
   *    `actualizado_en`) o de su etapa cambia la huella y se vuelven a leer. Las etapas (nombre, color, si se ven) y las
   *    asesoras se leen en cada petición, aparte (pocas filas);
   *  - el resumen de WhatsApp de cada lead se recalcula solo si cambian esas filas, la foto del sincronizador
   *    (`version`) o las citas y pagos que adelantan la etapa;
   *  - el nombre y el teléfono están cifrados (AES-GCM), así que buscar exige descifrarlos: se descifran una vez y quedan
   *    en la caché de la cuenta ({@link listas}) por lead y `actualizado_en` (un cambio del lead lo vuelve a descifrar;
   *    uno borrado sale). Sin búsqueda solo se descifra la página. La caché vive en la memoria de la API, como las
   * conversaciones de Chatwoot, y se suelta sola tras {@link TEXTOS_INACTIVIDAD_MS} sin uso (punto 2);
   *  - las conversaciones salen de la foto en memoria del sincronizador, como siempre.
   * Alcance y etapas visibles: los de {@link leads}.
   */
  async paginaLeads(contexto: Contexto, consultaCruda: Record<string, unknown>): Promise<PaginaLeads> {
    const cuentaId = exigirCuenta(contexto);
    const leida = leerConsultaLeads(consultaCruda);
    if ('errores' in leida) throw new ErrorValidacion('Revisa los filtros de la lista de leads.', leida.errores);
    const consulta = leida.valor;
    const todos = (await ambitoDeRuta(this.db, contexto, ['lead:leer'])) === 'todos';
    const visible = todos ? 'pl.activo' : `pl.activo AND ${visibleSql('pl', '$2')}`;
    const [cache, etapas, totales, { indice, senales }] = await Promise.all([
      this.cacheDeLista(cuentaId),
      this.db.query<{ etapa_id: string; etapa_nombre: string; color: string; pipeline_id: string; pipeline_nombre: string }>(
        `SELECT pe.id AS etapa_id, pe.nombre AS etapa_nombre, pe.color, pl.id AS pipeline_id, pl.nombre AS pipeline_nombre
         FROM pipelines pl JOIN pipeline_etapas pe ON pe.pipeline_id = pl.id
         WHERE pl.cuenta_id = $1 AND ${visible}`,
        todos ? [cuentaId] : [cuentaId, contexto.actor.id],
      ),
      this.totalesLeads(cuentaId, todos ? 'todos' : 'propios', contexto.actor.id),
      this.preparar(cuentaId),
    ]);
    const etapaPorId = new Map(etapas.rows.map(e => [e.etapa_id, e]));
    const buscando = Boolean(consulta.q?.trim());
    const textos = buscando ? await this.textosDe(cache, cuentaId, cache.filas, true) : null;
    const resumenes = this.resumenesDe(cache, indice, senales);

    type Entrada = LeadFiltrable & { conversacion: ResumenConversacionesVista | null; fila: FilaLeadLista };
    // Ámbito «propios» (`ambito-propios.ts`): la caché es de la cuenta; aquí quedan solo sus leads (y los sin asesora),
    // antes de buscar, filtrar y contar.
    const filasVisibles = todos ? cache.filas : cache.filas.filter(f => leadPropio(f.asignado_a, contexto.actor.id));
    const entradas: Entrada[] = filasVisibles.map(fila => {
      const etapa = fila.etapa_id ? etapaPorId.get(fila.etapa_id) : undefined;
      const texto = textos?.get(fila.id);
      return {
        id: fila.id,
        // Sin búsqueda, el nombre y el teléfono no filtran: se descifran solo los de la página (abajo).
        nombre: texto?.nombre ?? '',
        telefono: texto?.telefono ?? '',
        notas: texto?.notas ?? null,
        canal: fila.canal,
        estado: fila.estado,
        utmCampana: fila.utm_campana,
        creadoEn: fila.creado_en.toISOString(),
        pipeline: etapa
          ? { pipelineId: etapa.pipeline_id, pipelineNombre: etapa.pipeline_nombre, etapaId: etapa.etapa_id, etapaNombre: etapa.etapa_nombre, color: etapa.color }
          : null,
        conversacion: resumenes.get(fila.id) ?? null,
        fila,
      };
    });
    const sincronizacion = this.estado();
    const resultado = filtrarLeads(entradas, consulta, { hoy: hoyEnBogota(), sincronizacionConfigurada: sincronizacion.configurado });

    const pagina = resultado.items;
    const deLaPagina = textos ?? (await this.textosDe(cache, cuentaId, pagina.map(e => e.fila), false));
    // con `CRM_BUSQUEDA_MEMORIA_MIN=0` no queda nada descifrado entre peticiones.
    if (minutosMemoriaBusqueda() === 0) cache.textos = new Map();
    const [asesoras, conCupo] = await Promise.all([
      this.nombresDeUsuarios(pagina.map(e => e.fila.asignado_a)),
      this.conCupoApartado(cuentaId, indice, pagina.map(e => e.fila)),
    ]);
    return {
      items: pagina.map(({ fila, pipeline, conversacion }) => {
        const texto = deLaPagina.get(fila.id);
        return {
          id: fila.id,
          nombre: texto?.nombre ?? '',
          telefono: texto?.telefono ?? '',
          canal: fila.canal,
          estado: fila.estado,
          clienteId: fila.cliente_id,
          notas: texto?.notas ?? null,
          utmOrigen: fila.utm_origen,
          utmCampana: fila.utm_campana,
          creadoEn: fila.creado_en.toISOString(),
          asignadoA: fila.asignado_a ? { id: fila.asignado_a, nombre: asesoras.get(fila.asignado_a) ?? 'Usuario retirado' } : null,
          servicioInteresId: fila.servicio_interes_id,
          conversacion,
          pipeline,
          cupoApartado: conCupo.has(fila.id),
        };
      }),
      pagina: resultado.pagina,
      porPagina: resultado.porPagina,
      total: resultado.total,
      conteos: resultado.conteos,
      totales,
      opciones: resultado.opciones,
      sincronizacion,
    };
  }

  /**
   * De los leads de una página, los que tienen un cupo que la IA apartó y nadie ha confirmado ni liberado (estado
   * `apartada` en `agenda_ia_reservas`), por el lead o por una de sus conversaciones, como las lee el pipeline
   * automático. Una consulta para toda la página.
   */
  private async conCupoApartado(cuentaId: string, indice: Indice, filas: readonly FilaLeadLista[]): Promise<Set<string>> {
    if (filas.length === 0) return new Set();
    const leadDeConversacion = new Map<string, string>();
    for (const f of filas) {
      for (const c of this.deLaPersona(indice, [f.id], f.telefono_hash)) leadDeConversacion.set(String(c.id), f.id);
    }
    const reservas = await this.db.query<{ lead_id: string | null; chatwoot_conversacion_id: string | null }>(
      `SELECT lead_id, chatwoot_conversacion_id FROM agenda_ia_reservas
       WHERE cuenta_id = $1 AND estado = 'apartada' AND (lead_id = ANY($2::uuid[]) OR chatwoot_conversacion_id = ANY($3::text[]))`,
      [cuentaId, filas.map(f => f.id), [...leadDeConversacion.keys()]],
    );
    const ids = new Set(filas.map(f => f.id));
    const salida = new Set<string>();
    for (const r of reservas.rows) {
      if (r.lead_id && ids.has(r.lead_id)) salida.add(r.lead_id);
      const porConversacion = r.chatwoot_conversacion_id ? leadDeConversacion.get(r.chatwoot_conversacion_id) : undefined;
      if (porConversacion) salida.add(porConversacion);
    }
    return salida;
  }

  /**
   * las filas de la lista de Leads de la cuenta, de la caché si la huella de la base no cambió (ver
   * {@link paginaLeads}). Cada uso alarga {@link TEXTOS_INACTIVIDAD_MS} la vida de la caché de la cuenta.
   */
  private async cacheDeLista(cuentaId: string): Promise<CacheListaLeads> {
    const huella = await this.db.query<{ n: string | number; suma: string | null }>(
      `SELECT count(*) AS n, sum(hashtextextended(l.id::text || l.actualizado_en::text || coalesce(pp.etapa_id::text, ''), 0))::text AS suma
       FROM leads l
       LEFT JOIN pipeline_posiciones pp ON pp.cuenta_id = l.cuenta_id AND pp.lead_id = l.id
       WHERE l.cuenta_id = $1`,
      [cuentaId],
    );
    const clave = `${huella.rows[0]?.n ?? 0}:${huella.rows[0]?.suma ?? ''}`;
    let cache = this.listas.get(cuentaId);
    if (cache?.huella !== clave) {
      const filas = await this.db.query<FilaLeadLista>(
        `SELECT l.id, l.actualizado_en, l.telefono_hash, l.canal, l.estado, l.cliente_id, l.utm_origen, l.utm_campana,
                l.creado_en, l.asignado_a, l.servicio_interes_id, pp.etapa_id
         FROM leads l
         LEFT JOIN pipeline_posiciones pp ON pp.cuenta_id = l.cuenta_id AND pp.lead_id = l.id
         WHERE l.cuenta_id = $1`,
        [cuentaId],
      );
      if (cache?.soltar) clearTimeout(cache.soltar);
      // Lo descifrado se conserva solo de los leads que siguen en la base (cada uno se compara por su `actualizado_en`
      // al usarlo): uno borrado o suprimido (protección de datos) sale de la memoria en la primera lectura de la lista tras borrarlo.
      const siguen = new Set(filas.rows.map(f => f.id));
      const textos = new Map([...(cache?.textos ?? new Map<string, TextoLead>())].filter(([id]) => siguen.has(id)));
      cache = { huella: clave, filas: filas.rows, claveResumenes: '', resumenes: new Map(), textos, soltar: null };
      this.listas.set(cuentaId, cache);
    }
    if (cache.soltar) clearTimeout(cache.soltar);
    cache.soltar = setTimeout(() => this.listas.delete(cuentaId), (minutosMemoriaBusqueda() || TEXTOS_INACTIVIDAD_MS / 60_000) * 60_000);
    cache.soltar.unref?.();
    return cache;
  }

  /**
   * el resumen de WhatsApp de cada lead de la lista, recalculado solo si cambiaron las filas, la foto del
   * sincronizador o las señales del CRM (citas y pagos).
   */
  private resumenesDe(cache: CacheListaLeads, indice: Indice, senales: SenalesCrm): Map<string, ResumenConversacionesVista | null> {
    let huellaSenales = 0;
    for (const [hash, etapa] of senales) huellaSenales = (huellaSenales * 31 + hashCorto(hash + etapa)) | 0;
    const clave = `${cache.huella}|${this.estado().version}|${senales.size}:${huellaSenales}`;
    if (cache.claveResumenes !== clave) {
      cache.resumenes = new Map(cache.filas.map(f => [f.id, this.resumen(this.deLaPersona(indice, [f.id], f.telefono_hash), senales)]));
      cache.claveResumenes = clave;
    }
    return cache.resumenes;
  }

  /**
   * nombre, teléfono (descifrados) y notas de los leads pedidos, desde la caché de la cuenta; lo que falta o
   * cambió (otro `actualizado_en`) se lee y se descifra ahora, en una sola consulta. Con `todos` (una búsqueda sobre la
   * lista entera) la caché queda solo con esos leads: lo borrado se va.
   */
  private async textosDe(
    cache: CacheListaLeads,
    cuentaId: string,
    filas: readonly { id: string; actualizado_en: Date }[],
    todos: boolean,
  ): Promise<Map<string, TextoLead>> {
    const previa = cache.textos;
    const faltan = filas.filter(f => previa.get(f.id)?.en !== f.actualizado_en.getTime()).map(f => f.id);
    if (faltan.length > 0) {
      const leidas = await this.db.query<{ id: string; actualizado_en: Date; nombre_cifrado: string; telefono_cifrado: string; notas: string | null }>(
        `SELECT id, actualizado_en, nombre_cifrado, telefono_cifrado, notas FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, faltan],
      );
      for (const f of leidas.rows) {
        previa.set(f.id, {
          en: f.actualizado_en.getTime(),
          nombre: this.cifrador.descifrar(f.nombre_cifrado),
          telefono: this.cifrador.descifrar(f.telefono_cifrado),
          notas: f.notas,
        });
      }
    }
    const salida = new Map<string, TextoLead>();
    for (const f of filas) {
      const t = previa.get(f.id);
      if (t) salida.set(f.id, t);
    }
    if (todos) cache.textos = salida;
    return salida;
  }

  /** Nombre de cada usuario (la asesora a cargo), en una consulta. */
  private async nombresDeUsuarios(ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const unicos = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (unicos.length === 0) return new Map();
    const filas = await this.db.query<{ id: string; nombre_completo: string }>(`SELECT id, nombre_completo FROM usuarios WHERE id = ANY($1::uuid[])`, [unicos]);
    return new Map(filas.rows.map(f => [f.id, f.nombre_completo]));
  }

  /** la caché de la lista de Leads de cada cuenta (ver {@link paginaLeads}). */
  private readonly listas = new Map<string, CacheListaLeads>();

  /**
   * los leads de la cuenta por estado, contados en la base (la misma cuenta que la lista, sin su tope). Con
   * ámbito «propios», solo los que `usuarioId` ve.
   */
  private async totalesLeads(cuentaId: string, ambito: Ambito, usuarioId: string): Promise<TotalesLeads> {
    const filas = await this.db.query<{ estado: EstadoLead; n: number | string }>(
      `SELECT l.estado, count(*) AS n FROM leads l
       WHERE l.cuenta_id = $1${filtroPropios('lead', ambito, 'l', '$1', '$2::uuid')} GROUP BY l.estado`,
      [cuentaId, usuarioId],
    );
    const porEstado = Object.fromEntries(ESTADOS_LEAD.map(e => [e, 0])) as Record<EstadoLead, number>;
    for (const f of filas.rows) if (f.estado in porEstado) porEstado[f.estado] = Number(f.n);
    return { todos: Object.values(porEstado).reduce((a, b) => a + b, 0), porEstado };
  }

  /** Resumen de conversaciones de cada cliente que tenga alguna (la lista de clientes la sirve `/clientes`). */
  async resumenesClientes(contexto: Contexto): Promise<ListaConSincronizacion<{ id: string; conversacion: ResumenConversacionesVista }>> {
    const cuentaId = exigirCuenta(contexto);
    const ambito = await ambitoDeRuta(this.db, contexto, ['cliente:leer']);
    const { indice, senales } = await this.preparar(cuentaId);
    const items: { id: string; conversacion: ResumenConversacionesVista }[] = [];
    if (indice.porFicha.size + indice.porHash.size > 0) {
      const clientes = await this.clientesConLeads(cuentaId);
      const visibles = ambito === 'todos' ? null : await idsVisibles(this.db, cuentaId, contexto.actor.id, 'cliente', clientes.map(p => p.id), ambito);
      for (const p of clientes) {
        if (visibles && !visibles.has(p.id)) continue;
        const resumen = this.resumen(this.deLaPersona(indice, [p.id, ...p.leads], p.telefono_hash), senales);
        if (resumen) items.push({ id: p.id, conversacion: resumen });
      }
    }
    return { items, sincronizacion: this.estado() };
  }

  /** Las conversaciones de una persona, para su ficha. Queda en la auditoría. */
  async dePersona(contexto: Contexto, tipo: 'lead' | 'cliente', id: string): Promise<ConversacionesPersonaVista> {
    const { cuentaId, propias, senales } = await this.conversacionesDe(contexto, tipo, id);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'conversaciones_leidas',
      recurso: tipo,
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { conversaciones: propias.length },
    });
    return {
      tipo,
      id,
      resumen: this.resumen(propias, senales),
      conversaciones: propias.map(c => this.vista(c, senales)),
      sincronizacion: this.estado(),
    };
  }

  /**
   * ¿Es `conversacionId` una de las conversaciones de esa persona? La persona tiene que verse con el ámbito de quien
   * pregunta (sin su módulo, 403; ajena o inexistente, 404). La usa «Enviar por chat» de Documentos antes de escribir.
   */
  async esDeLaPersona(contexto: Contexto, tipo: 'lead' | 'cliente', id: string, conversacionId: number): Promise<boolean> {
    const { propias } = await this.conversacionesDe(contexto, tipo, id);
    return propias.some(c => c.id === conversacionId);
  }

  /** Las conversaciones de una persona que quien pregunta ve (`ambito-propios.ts`), la más reciente primero. */
  private async conversacionesDe(
    contexto: Contexto,
    tipo: 'lead' | 'cliente',
    id: string,
  ): Promise<{ cuentaId: string; propias: ConversacionDerivada[]; senales: SenalesCrm }> {
    const cuentaId = exigirCuenta(contexto);
    // Con el módulo de la persona (sin él, 403) y su ámbito (ajena, 404: `ambito-propios.ts`).
    await exigirVisible(this.db, contexto, cuentaId, tipo, id);
    let claves: { ids: string[]; hash: string };
    if (tipo === 'lead') {
      const fila = await this.db.query<{ telefono_hash: string }>(`SELECT telefono_hash FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
      if (!fila.rows[0]) throw new ErrorNoEncontrado();
      claves = { ids: [id], hash: fila.rows[0].telefono_hash };
    } else {
      const fila = await this.db.query<{ telefono_hash: string }>(`SELECT telefono_hash FROM clientes WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
      if (!fila.rows[0]) throw new ErrorNoEncontrado();
      const leads = await this.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);
      claves = { ids: [id, ...leads.rows.map(l => l.id)], hash: fila.rows[0].telefono_hash };
    }
    const { indice, senales } = await this.preparar(cuentaId);
    const propias = this.deLaPersona(indice, claves.ids, claves.hash).sort((a, b) => b.ultimaActividad - a.ultimaActividad);
    return { cuentaId, propias, senales };
  }

  /**
   * Tablero de WhatsApp: conversaciones creadas en los últimos `dias` días
   * (del negocio, contando hoy), de todas las bandejas leídas o de una.
   * Todo sale de las conversaciones leídas de Chatwoot; ningún total se escribe a mano.
   */
  async tablero(contexto: Contexto, diasCrudo: unknown, bandejaCruda: unknown, ahora: number = Date.now()): Promise<TableroWhatsappVista> {
    const cuentaId = exigirCuenta(contexto);
    const dias = diasCrudo === undefined || diasCrudo === '' ? 30 : Number(diasCrudo);
    if (!Number.isInteger(dias) || dias < 1 || dias > DIAS_TABLERO_MAX) {
      throw new ErrorValidacion('Días inválidos.', [{ campo: 'dias', mensaje: `Entre 1 y ${DIAS_TABLERO_MAX}.` }]);
    }
    const bandeja = bandejaCruda === undefined || bandejaCruda === '' ? null : Number(bandejaCruda);
    if (bandeja !== null && (!Number.isInteger(bandeja) || bandeja < 1)) {
      throw new ErrorValidacion('Línea inválida.', [{ campo: 'bandeja', mensaje: 'Id numérico de la bandeja de Chatwoot.' }]);
    }

    const diasRango = rangoDeDias(ahora, dias);
    const desde = diasRango[0]!;
    const hasta = diasRango[diasRango.length - 1]!;
    const { senales } = await this.preparar(cuentaId);
    const propias = (await this.esCuentaDeChatwoot(cuentaId)) ? this.sincronizador.todas() : [];
    const convs = propias.filter(c => {
      const dia = diaBogota(c.creadaEn);
      return dia >= desde && dia <= hasta && (bandeja === null || c.bandejaId === bandeja);
    });

    const porDia = new Map(diasRango.map(d => [d, { dia: d, total: 0, agente: 0, asesora: 0, ambos: 0, nadie: 0 }]));
    const porResponde = new Map<QuienResponde, number>(QUIENES_RESPONDEN.map(q => [q, 0]));
    const porTratamiento = new Map<string | null, number>();
    const porEtapa = new Map<EtapaEmbudo, number>(ETAPAS_EMBUDO.map(e => [e, 0]));
    const asesoras = new Map<string, { conversaciones: number; mensajes: number; tiempos: number[] }>();
    const tiemposAgente: number[] = [];
    const tiemposAsesora: number[] = [];
    let conMensajes = 0;
    let conAgente = 0;
    let conAsesora = 0;

    for (const c of convs) {
      const responde = respondeDe(c);
      const etapa = etapaDe(c, this.senalDe(c, senales));
      const tratamiento = tratamientoDe(c.tratamientos);
      const dia = porDia.get(diaBogota(c.creadaEn));
      if (dia) {
        dia.total += 1;
        dia[responde] += 1;
      }
      porResponde.set(responde, (porResponde.get(responde) ?? 0) + 1);
      porTratamiento.set(tratamiento, (porTratamiento.get(tratamiento) ?? 0) + 1);
      porEtapa.set(etapa, (porEtapa.get(etapa) ?? 0) + 1);
      if (c.mensajesCliente > 0) {
        conMensajes += 1;
        if (responde === 'agente' || responde === 'ambos') conAgente += 1;
        if (responde === 'asesora' || responde === 'ambos') conAsesora += 1;
      }
      const tAgente = segundosEntre(c.primerEntrante, c.primeraAgente);
      if (tAgente !== null) tiemposAgente.push(tAgente);
      const tAsesora = segundosEntre(c.primerEntrante, c.primeraAsesora);
      if (tAsesora !== null) tiemposAsesora.push(tAsesora);
      for (const [nombre, datos] of Object.entries(c.asesoras)) {
        const acumulado = asesoras.get(nombre) ?? { conversaciones: 0, mensajes: 0, tiempos: [] };
        acumulado.conversaciones += 1;
        acumulado.mensajes += datos.mensajes;
        const t = segundosEntre(c.primerEntrante, datos.primera);
        if (t !== null) acumulado.tiempos.push(t);
        asesoras.set(nombre, acumulado);
      }
    }

    const etapas = ETAPAS_EMBUDO.map(etapa => ({
      etapa,
      total: porEtapa.get(etapa) ?? 0,
      alcanzaron: convs.filter(c => alcanzo(etapaDe(c, this.senalDe(c, senales)), etapa)).length,
    }));
    const agendaron = etapas.find(e => e.etapa === 'agendar')?.alcanzaron ?? 0;
    const medianaAgente = percentil(tiemposAgente, 50);
    const medianaAsesora = percentil(tiemposAsesora, 50);

    const cifras: CifraTablero[] = [
      {
        codigo: 'conversaciones',
        etiqueta: 'Conversaciones nuevas',
        valor: convs.length,
        unidad: 'cantidad',
        formula: `Conversaciones de WhatsApp creadas en Chatwoot del ${desde} al ${hasta} (hora del negocio).`,
      },
      {
        codigo: 'respondidas_agente',
        etiqueta: 'Respondidas por el agente de IA',
        valor: porcentaje(conAgente, conMensajes),
        unidad: 'porcentaje',
        formula: 'Conversaciones con al menos un mensaje público del agente ÷ conversaciones en las que escribió el cliente × 100.',
      },
      {
        codigo: 'respondidas_asesora',
        etiqueta: 'Con respuesta de una asesora',
        valor: porcentaje(conAsesora, conMensajes),
        unidad: 'porcentaje',
        formula: 'Conversaciones con al menos un mensaje público de una persona del equipo (sin el usuario técnico del CRM) ÷ conversaciones en las que escribió el cliente × 100.',
      },
      {
        codigo: 'primera_respuesta_agente',
        etiqueta: 'Primera respuesta del agente (mediana)',
        valor: medianaAgente,
        unidad: 'segundos',
        formula: 'Mediana de los segundos entre el primer mensaje del cliente y el primer mensaje público del agente.',
      },
      {
        codigo: 'primera_respuesta_asesora',
        etiqueta: 'Primera respuesta de una asesora (mediana)',
        valor: medianaAsesora,
        unidad: 'segundos',
        formula: 'Mediana de los segundos entre el primer mensaje del cliente y el primer mensaje público de una persona del equipo.',
      },
      {
        codigo: 'llegaron_a_agendar',
        etiqueta: 'Llegaron a agendar o más',
        valor: porcentaje(agendaron, convs.length),
        unidad: 'porcentaje',
        formula: 'Conversaciones en etapa agendar, pago o cita ÷ conversaciones nuevas × 100. Etapa: etiquetas del agente + clasificador del cerebro + citas y pagos del CRM.',
      },
    ];

    return {
      desde,
      hasta,
      dias,
      bandeja,
      total: convs.length,
      cifras,
      porDia: [...porDia.values()],
      porResponde: QUIENES_RESPONDEN.map(responde => ({ responde, total: porResponde.get(responde) ?? 0 })),
      porTratamiento: [...porTratamiento.entries()]
        .map(([tratamiento, total]) => ({ tratamiento, total }))
        .sort((a, b) => b.total - a.total || String(a.tratamiento).localeCompare(String(b.tratamiento))),
      porEtapa: etapas,
      porAsesora: [...asesoras.entries()]
        .map(([nombre, a]) => ({ nombre, conversaciones: a.conversaciones, mensajes: a.mensajes, primeraRespuestaMedianaSeg: percentil(a.tiempos, 50) }))
        .sort((a, b) => b.conversaciones - a.conversaciones || a.nombre.localeCompare(b.nombre)),
      primeraRespuesta: {
        agente: { conversaciones: tiemposAgente.length, medianaSeg: medianaAgente, p90Seg: percentil(tiemposAgente, 90) },
        asesora: { conversaciones: tiemposAsesora.length, medianaSeg: medianaAsesora, p90Seg: percentil(tiemposAsesora, 90) },
      },
      sincronizacion: this.estado(),
    };
  }

  private async preparar(cuentaId: string): Promise<{ indice: Indice; senales: SenalesCrm }> {
    if (!(await this.esCuentaDeChatwoot(cuentaId))) return { indice: indiceVacio(), senales: new Map() };
    return { indice: indiceDeConversaciones(this.sincronizador.todas()), senales: await this.senalesCrm(cuentaId) };
  }

  /** Conversaciones de una persona: las que el agente enlazó a alguno de sus ids o las de su teléfono. Sin repetir. */
  private deLaPersona(indice: Indice, ids: readonly string[], hash: string | null): ConversacionDerivada[] {
    return conversacionesDePersona(indice, ids, hash);
  }

  private senalDe(c: ConversacionDerivada, senales: SenalesCrm): EtapaEmbudo | null {
    return c.identidadHash ? senales.get(c.identidadHash) ?? null : null;
  }

  private resumen(convs: readonly ConversacionDerivada[], senales: SenalesCrm): ResumenConversacionesVista | null {
    if (convs.length === 0) return null;
    let etapa: EtapaEmbudo = 'saludo';
    const tratamientos: Record<string, { veces: number; ultima: number }> = {};
    let agente = false;
    let asesora = false;
    const asesoras = new Set<string>();
    const etiquetas = new Set<string>();
    for (const c of convs) {
      etapa = masAvanzada(etapa, etapaDe(c, this.senalDe(c, senales)));
      for (const [t, v] of Object.entries(c.tratamientos)) {
        const previo = tratamientos[t] ?? { veces: 0, ultima: 0 };
        tratamientos[t] = { veces: previo.veces + v.veces, ultima: Math.max(previo.ultima, v.ultima) };
      }
      const r = respondeDe(c);
      agente ||= r === 'agente' || r === 'ambos';
      asesora ||= r === 'asesora' || r === 'ambos';
      for (const nombre of Object.keys(c.asesoras)) asesoras.add(nombre);
      for (const e of c.etiquetas) etiquetas.add(e);
    }
    return {
      conversaciones: convs.length,
      abiertas: convs.filter(c => c.estado !== 'resolved').length,
      ultimaActividad: new Date(Math.max(...convs.map(c => c.ultimaActividad))).toISOString(),
      etapa,
      tratamiento: tratamientoDe(tratamientos),
      responde: agente && asesora ? 'ambos' : agente ? 'agente' : asesora ? 'asesora' : 'nadie',
      asesoras: [...asesoras].sort(),
      etiquetas: [...etiquetas].sort(),
      // por qué líneas escribió (la de su última conversación primero), para la etiqueta y el filtro «Línea».
      lineas: lineasDeConversaciones(convs, id => this.sincronizador.nombreBandeja(id)),
    };
  }

  private vista(c: ConversacionDerivada, senales: SenalesCrm): ConversacionVista {
    return {
      id: c.id,
      bandejaId: c.bandejaId,
      bandeja: this.sincronizador.nombreBandeja(c.bandejaId),
      estado: c.estado,
      creadaEn: new Date(c.creadaEn).toISOString(),
      ultimaActividad: new Date(c.ultimaActividad).toISOString(),
      etiquetas: c.etiquetas,
      etapa: etapaDe(c, this.senalDe(c, senales)),
      tratamiento: tratamientoDe(c.tratamientos),
      tratamientos: tratamientosOrdenados(c.tratamientos),
      mensajesCliente: c.mensajesCliente,
      respondieron: [
        ...(c.mensajesAgente > 0 ? [{ quien: 'agente' as const, nombre: 'Agente de IA', mensajes: c.mensajesAgente }] : []),
        ...Object.entries(c.asesoras)
          .sort((a, b) => b[1].mensajes - a[1].mensajes)
          .map(([nombre, a]) => ({ quien: 'asesora' as const, nombre, mensajes: a.mensajes })),
      ],
      responde: respondeDe(c),
      primeraRespuestaAgenteSeg: segundosEntre(c.primerEntrante, c.primeraAgente),
      primeraRespuestaAsesoraSeg: segundosEntre(c.primerEntrante, c.primeraAsesora),
      notas: c.notas.map(n => ({ autor: n.autor, tipo: n.tipo, texto: n.texto, en: new Date(n.en).toISOString() })),
    };
  }

  private async clientesConLeads(cuentaId: string): Promise<{ id: string; telefono_hash: string; leads: string[] }[]> {
    const consulta = await this.db.query<{ id: string; telefono_hash: string; leads: string[] | null }>(
      `SELECT p.id, p.telefono_hash,
              (SELECT array_agg(l.id::text) FROM leads l WHERE l.cuenta_id = p.cuenta_id AND l.cliente_id = p.id) AS leads
       FROM clientes p WHERE p.cuenta_id = $1 ORDER BY p.creado_en DESC LIMIT ${TOPE_PERSONAS}`,
      [cuentaId],
    );
    return consulta.rows.map(f => ({ id: f.id, telefono_hash: f.telefono_hash, leads: f.leads ?? [] }));
  }

  /**
   * Clientes con una cita viva (`cita`) o un pago con comprobante (`pago`), por hash del teléfono.
   *
   * solo vuelven los clientes que tienen alguna de las dos (antes, una fila por cliente con dos `EXISTS`
   * correlacionados: con 5.000 clientes el plan pasaba del umbral del JIT y tardaba 113 ms, 98 de ellos compilando).
   */
  private async senalesCrm(cuentaId: string): Promise<SenalesCrm> {
    const consulta = await this.db.query<{ telefono_hash: string; cita: boolean; pago: boolean }>(
      `SELECT p.telefono_hash, bool_or(s.tipo = 'cita') AS cita, bool_or(s.tipo = 'pago') AS pago
       FROM (
         SELECT c.cliente_id, 'cita' AS tipo FROM citas c
         WHERE c.cuenta_id = $1 AND c.estado IN ('propuesta', 'confirmada_local', 'asistio', 'no_asistio')
         UNION
         SELECT g.cliente_id, 'pago' AS tipo FROM pagos g
         WHERE g.estado IN ('pago_pendiente_validacion', 'validado_humano')
       ) s
       JOIN clientes p ON p.id = s.cliente_id AND p.cuenta_id = $1
       GROUP BY p.telefono_hash`,
      [cuentaId],
    );
    const senales: SenalesCrm = new Map();
    for (const f of consulta.rows) {
      if (f.cita) senales.set(f.telefono_hash, 'cita');
      else if (f.pago) senales.set(f.telefono_hash, 'pago');
    }
    return senales;
  }

  private cuentaCache: { id: string | null; expira: number } | null = null;

  /** La cuenta de Chatwoot es la de la cuenta activa del CRM (la misma regla que la API interna del agente). */
  private async esCuentaDeChatwoot(cuentaId: string): Promise<boolean> {
    const ahora = Date.now();
    if (!this.cuentaCache || ahora >= this.cuentaCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaCache.id === cuentaId;
  }
}

/** Un hash de 32 bits de un texto (para la huella de las señales del CRM; no es seguridad). */
function hashCorto(texto: string): number {
  let h = 0;
  for (let i = 0; i < texto.length; i++) h = (h * 31 + texto.charCodeAt(i)) | 0;
  return h;
}

/** Porcentaje con un decimal, o `null` si no hay base (un 0 % sobre nada miente). */
export function porcentaje(parte: number, total: number): number | null {
  if (total === 0) return null;
  return Math.round((parte / total) * 1000) / 10;
}

/** Los `dias` días del negocio que terminan hoy, de más antiguo a más reciente. */
export function rangoDeDias(ahora: number, dias: number): string[] {
  const salida: string[] = [];
  // Mediodía de hoy en la zona del negocio y hacia atrás de 24 en 24 h.
  const hoy = diaBogota(ahora);
  const base = instanteEnZona(hoy, '12:00').getTime();
  for (let i = dias - 1; i >= 0; i--) salida.push(diaBogota(base - i * 86_400_000));
  return salida;
}
