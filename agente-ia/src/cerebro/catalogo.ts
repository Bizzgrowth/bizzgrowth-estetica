/*
 * ─── Cerebro con herramientas: el conocimiento del negocio (catálogo, datos, reglas), SOLO del CRM ──────────────────
 *
 * Una sola fuente: el CRM (`/api/interno/agente/catalogo/*`, `negocio`, `reglas`; contrato en `contrato-catalogo.ts`), que es
 * la base que el negocio edita.: los JSON de `agente-ia/conocimiento/` ya no
 * son el respaldo del modo con IA. Si el CRM no responde, responde la última respuesta buena del CRM para esa consulta
 * (`CacheConocimientoCrm`: memoria y `conocimiento_crm_cache`); si nunca se leyó, vuelve vacío con `fuente: 'sin_crm'` y el
 * cerebro no afirma datos del negocio (ofrece la asesoría y lo deja en la traza). El camino de reglas
 * (`AGENTE_CEREBRO` vacío) no pasa por aquí y sigue con sus JSON.
 * Al modelo solo vuelve lo encontrado, con un tope de caracteres. `fuente` dice de dónde salió (para medir y para la traza).
 */
import { fechaBogota, promocionVigente, type PeticionPromocionesPersona, type PromocionParaAgente } from '../comun/contratos';
import { CacheConocimientoCrm, claveDeConsulta, type OrigenConocimiento } from './cache-conocimiento';
import {
  leerBuscarCatalogo,
  leerNegocio,
  leerIndiceCatalogo,
  leerMaterial,
  leerPromociones,
  leerReglas,
  leerTemasNegocio,
  type DatoNegocio,
  type MaterialCatalogo,
  type NoSeHaceCatalogo,
  type NoSeHaceIndice,
  type ServicioCatalogo,
  type ReglaNegocio,
  type TemaNegocio,
} from './contrato-catalogo';

/** Lo que el cerebro necesita del CRM para el conocimiento (las funciones de `CrmInterno`). */
export interface FuenteCatalogoCrm {
  agenteCatalogoBuscar?(consulta: string): Promise<unknown>;
  agenteCatalogoIndice?(): Promise<unknown>;
  agenteNegocio?(tema: string): Promise<unknown>;
  /** Todos los temas vigentes de una categoría (`negocio?categoria=`): lo fijo del prefijo. */
  agenteNegocioCategoria?(categoria: string): Promise<unknown>;
  agenteReglas?(tema: string): Promise<unknown>;
  /** Promociones (099): las encendidas y vigentes hoy. Solo lectura. */
  agentePromociones?(): Promise<unknown>;
  /** las que le aplican hoy a quien escribe (POST con la persona). Solo lectura. */
  agentePromocionesPersona?(peticion: PeticionPromocionesPersona): Promise<unknown>;
  /** la huella del código de una promoción (HMAC con el token de servicio), para no dejarlo salir. */
  huellaCodigoPromocion?(ref: string, normalizado: string): string;
  /** el material encendido que la IA puede mandar. Solo lectura. */
  agenteMaterial?(): Promise<unknown>;
}

export type Fuente = OrigenConocimiento;
export interface Encontrado<T> {
  fuente: Fuente;
  valor: T;
}

/** Tope de lo que vuelve al modelo por consulta. */
export const MAX_CARACTERES_CONSULTA = 1_800;
/** Lo fijo del prefijo (índice y temas del negocio) leído del CRM hace menos que esto vale sin volver a preguntar. */
export const VIGENCIA_FIJOS_MS = 60_000;
/** Las categorías de `negocio_temas_agente` que van completas en el prefijo (la ficha del negocio). */
export const CATEGORIAS_FIJAS = ['datos_negocio', 'reglas_servicios'] as const;

/** Lo que devuelve buscar en el catálogo: los servicios y lo que el negocio marcó que NO hace. */
export type EncontradoCatalogo = Encontrado<ServicioCatalogo[]> & { noSeHace?: NoSeHaceCatalogo[] };
/** El índice del catálogo y, si el CRM la manda, la lista completa de lo que no se hace. */
export type EncontradoIndice = Encontrado<string[]> & { noSeHace?: NoSeHaceIndice[]; descripciones?: (string | null)[] };

/** El puerto del conocimiento del cerebro. Nunca lanza: lo que no encuentra vuelve vacío. */
export interface PuertoConocimiento {
  buscarServicio(consulta: string): Promise<EncontradoCatalogo>;
  indice(): Promise<EncontradoIndice>;
  datosNegocio(tema: string): Promise<Encontrado<DatoNegocio[]>>;
  /** Los temas vigentes de la ficha del negocio (`CATEGORIAS_FIJAS`), para el prefijo. */
  temasFijos?(): Promise<Encontrado<TemaNegocio[]>>;
  reglas(tema: string): Promise<Encontrado<ReglaNegocio[]>>;
  /**
   * Promociones (099): las encendidas y vigentes hoy en la ciudad del negocio, para el prefijo. Opcional: sin él, ninguna. `ahora`: el reloj
   * del turno (el de la agenda), para que «hoy» sea el mismo día que ve el resto del turno (demos con el tiempo acelerado).
   */
  promociones?(ahora?: Date): Promise<Encontrado<PromocionParaAgente[]>>;
  /**
   * las promociones que le aplican hoy a ESA persona (el CRM decide con `elegibilidadPromocion`), o `null` si no se
   * pudieron leer (un CRM anterior, sin la ruta, o caído): entonces solo valen las de toda la cuenta (`promociones`).
   */
  promocionesDe?(peticion: PeticionPromocionesPersona, ahora?: Date): Promise<PromocionParaAgente[] | null>;
  /** la huella del código de una promoción (la del CRM), si quien llama tiene el token. */
  huellaCodigoPromocion?(ref: string, normalizado: string): string;
  /** el material que la IA puede mandar (lo encendido en el CRM). Opcional: sin él, ninguno. */
  material?(): Promise<Encontrado<MaterialCatalogo[]>>;
}

/** El peor origen de varios (para un dato que junta dos consultas). Pura. */
export function peorFuente(...fuentes: Fuente[]): Fuente {
  return fuentes.includes('sin_crm') ? 'sin_crm' : fuentes.includes('cache') ? 'cache' : 'crm';
}

/** El conocimiento del CRM, con la última respuesta buena como respaldo. `cache`: la compartida del proceso. */
export class ConocimientoDelCrm implements PuertoConocimiento {
  constructor(
    private readonly crm: FuenteCatalogoCrm | null,
    private readonly cache: CacheConocimientoCrm = new CacheConocimientoCrm(),
  ) {
    // solo si el CRM sabe calcular la huella (el cliente real, con el token de servicio).
    const huella = crm?.huellaCodigoPromocion;
    if (huella) this.huellaCodigoPromocion = (ref, normalizado) => huella.call(crm, ref, normalizado);
  }

  readonly huellaCodigoPromocion?: (ref: string, normalizado: string) => string;

  async buscarServicio(consulta: string): Promise<EncontradoCatalogo> {
    const crm = this.crm?.agenteCatalogoBuscar ? () => this.crm!.agenteCatalogoBuscar!(consulta) : null;
    const r = await this.cache.consultar(claveDeConsulta('buscar', consulta), crm, leerBuscarCatalogo);
    if (!r.valor) return { fuente: r.fuente, valor: [] };
    return { fuente: r.fuente, valor: r.valor.resultados, ...(r.valor.noSeHace?.length ? { noSeHace: r.valor.noSeHace } : {}) };
  }

  async indice(): Promise<EncontradoIndice> {
    const crm = this.crm?.agenteCatalogoIndice ? () => this.crm!.agenteCatalogoIndice!() : null;
    const r = await this.cache.consultar('indice', crm, leerIndiceCatalogo, { vigenciaMs: VIGENCIA_FIJOS_MS });
    if (!r.valor) return { fuente: r.fuente, valor: [] };
    return { fuente: r.fuente, valor: r.valor.servicios, ...(r.valor.noSeHace ? { noSeHace: r.valor.noSeHace } : {}), ...(r.valor.descripciones ? { descripciones: r.valor.descripciones } : {}) };
  }

  async datosNegocio(tema: string): Promise<Encontrado<DatoNegocio[]>> {
    const crm = this.crm?.agenteNegocio ? () => this.crm!.agenteNegocio!(tema) : null;
    const r = await this.cache.consultar(claveDeConsulta('negocio', tema), crm, leerNegocio);
    return { fuente: r.fuente, valor: r.valor?.datos ?? [] };
  }

  async temasFijos(): Promise<Encontrado<TemaNegocio[]>> {
    const partes = await Promise.all(
      CATEGORIAS_FIJAS.map((categoria) => {
        const crm = this.crm?.agenteNegocioCategoria ? () => this.crm!.agenteNegocioCategoria!(categoria) : null;
        return this.cache.consultar(`temas:${categoria}`, crm, leerTemasNegocio, { vigenciaMs: VIGENCIA_FIJOS_MS });
      }),
    );
    return { fuente: peorFuente(...partes.map((p) => p.fuente)), valor: partes.flatMap((p) => p.valor ?? []) };
  }

  async reglas(tema: string): Promise<Encontrado<ReglaNegocio[]>> {
    const crm = this.crm?.agenteReglas ? () => this.crm!.agenteReglas!(tema) : null;
    const r = await this.cache.consultar(claveDeConsulta('reglas', tema), crm, leerReglas);
    return { fuente: r.fuente, valor: r.valor?.reglas ?? [] };
  }

  /**
   * Promociones: las encendidas y vigentes del módulo «Promociones» del CRM, la única fuente. Como lo
   * fijo del prefijo, lo leído hace menos de `VIGENCIA_FIJOS_MS` vale sin volver a preguntar: una promoción encendida o
   * apagada llega en un minuto, como el conocimiento. Se vuelven a filtrar con la fecha de hoy en la ciudad del negocio: si el CRM no
   * responde y se usa la última respuesta buena, la que ya terminó no se dice. `ahora`: el reloj (las pruebas lo fijan).
   */
  /** el material encendido. Un 404 (un CRM sin la 134) es «no hay material», como las promociones. */
  async material(): Promise<Encontrado<MaterialCatalogo[]>> {
    const crm = this.crm?.agenteMaterial
      ? async () => {
          try {
            return await this.crm!.agenteMaterial!();
          } catch (error) {
            if ((error as { estado?: unknown } | null)?.estado === 404) return { material: [] };
            throw error;
          }
        }
      : null;
    if (!crm) return { fuente: 'crm', valor: [] };
    const r = await this.cache.consultar('material', crm, leerMaterial, { vigenciaMs: VIGENCIA_FIJOS_MS });
    return { fuente: r.fuente, valor: r.valor ?? [] };
  }

  async promociones(ahora: Date = new Date()): Promise<Encontrado<PromocionParaAgente[]>> {
    // Un 404 (un CRM sin el módulo, o revertido) es «no hay promociones»: una respuesta buena y vacía, no un CRM caído. Así
    // no cuenta como fallo para el resto del conocimiento ni pisa la copia con un error (no depende del orden de despliegue).
    const crm = this.crm?.agentePromociones
      ? async () => {
          try {
            return await this.crm!.agentePromociones!();
          } catch (error) {
            if ((error as { estado?: unknown } | null)?.estado === 404) return { hoy: '', promociones: [] };
            throw error;
          }
        }
      : null;
    if (!crm) return { fuente: 'crm', valor: [] };
    const r = await this.cache.consultar('promociones', crm, leerPromociones, { vigenciaMs: VIGENCIA_FIJOS_MS });
    const hoy = fechaBogota(ahora);
    return { fuente: r.fuente, valor: (r.valor?.promociones ?? []).filter((p) => promocionVigente({ ...p, habilitada: true }, hoy)) };
  }

  /**
   * las promociones de ESA persona, en vivo en cada turno (dependen de quién es; no se guardan en la caché
   * compartida, que es de lo que vale para toda la cuenta). Sin la ruta (un CRM anterior: 404), con el CRM caído o con una
   * respuesta fuera de forma: `null`, y el cerebro usa solo las de toda la cuenta, que nunca traen las de un público
   * restringido. Se vuelven a filtrar con la fecha de hoy en la ciudad del negocio. Nunca lanza.
   */
  async promocionesDe(peticion: PeticionPromocionesPersona, ahora: Date = new Date()): Promise<PromocionParaAgente[] | null> {
    const leer = this.crm?.agentePromocionesPersona;
    if (!leer) return null;
    try {
      const r = leerPromociones(await leer.call(this.crm, peticion));
      if (!r) return null;
      const hoy = fechaBogota(ahora);
      return r.promociones.filter((p) => promocionVigente({ ...p, habilitada: true }, hoy));
    } catch {
      return null;
    }
  }
}
