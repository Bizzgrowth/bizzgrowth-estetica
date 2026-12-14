import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CAMPOS_FICHA_AGENTE,
  CATEGORIAS_TEMA_NEGOCIO,
  COLUMNA_CAMPO_AGENTE,
  ValidadorServicio,
  validarFichaAgente,
  validarSiPreguntan,
  validarTemaNegocio,
  type AccionCarga,
  type CampoPorConfirmar,
  type CategoriaTemaNegocio,
  type DetalleCampo,
  type FichaAgenteEntrada,
  type FichaAgenteVista,
  type ServicioAgente,
  type RespuestaBuscarCatalogo,
  type RespuestaNegocioAgente,
  type RespuestaIndiceCatalogo,
  type RespuestaReglasAgente,
  type ResultadoCarga,
  type SiPreguntanAgente,
  type SiPreguntanEntrada,
  type SiPreguntanVista,
  type TemaNegocioEntrada,
  type TemaNegocioVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { SincronizadorRespuestasRapidas } from '../respuestas-rapidas/sincronizador-respuestas-rapidas';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { preciosDeciblesVigentes } from '../precios/precios-decibles';
import { comparable, nombraTermino, palabrasDe, puntaje, puntajeTema } from './busqueda';

/** Quién escribe: una persona desde el panel o el script de carga (sin persona: `actorId` null). */
interface Quien {
  cuentaId: string;
  actorId: string | null;
  solicitudId: string;
  origen: 'panel' | 'carga';
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columnas de texto de la ficha, en el orden de `CAMPOS_FICHA_AGENTE`. */
const COLUMNAS_TEXTO = CAMPOS_FICHA_AGENTE.map(c => COLUMNA_CAMPO_AGENTE[c]);
/** Columna SQL → campo del contrato (para `por_confirmar`, que se guarda con nombres de columna). */
const CAMPO_DE_COLUMNA = new Map<string, CampoPorConfirmar>(
  (Object.entries(COLUMNA_CAMPO_AGENTE) as [CampoPorConfirmar, string][]).map(([campo, columna]) => [columna, campo]),
);

interface FilaFicha {
  servicio_id: string;
  sinonimos: string[];
  para_quien: string | null;
  sesiones: string | null;
  duracion_servicio: string | null;
  recuperacion_cuidados: string | null;
  resultados: string | null;
  duracion_efecto: string | null;
  contraindicaciones: string | null;
  ademas: string | null;
  precio_decible: boolean;
  codigos_catalogo: string[];
  por_confirmar: string[];
  pendientes_negocio: string[];
  fuentes: Record<string, string> | string;
  version: number;
  origen: 'panel' | 'carga';
  actualizado_por_nombre: string | null;
  actualizado_en: Date | string;
}

interface FilaTema {
  id: string;
  clave: string;
  categoria: CategoriaTemaNegocio;
  tema: string;
  valor: string;
  palabras_clave: string[];
  visible_agente: boolean;
  por_confirmar: boolean;
  fuente: string | null;
  orden: number;
  activo: boolean;
  version: number;
  origen: 'panel' | 'carga';
  actualizado_en: Date | string;
}

interface FilaSiPreguntan {
  id: string;
  clave: string;
  tipo: 'ofrecer' | 'no_se_hace';
  pregunta: string;
  sinonimos: string[];
  respuesta: string;
  servicio_id: string | null;
  servicio_codigo: string | null;
  servicio_nombre: string | null;
  por_confirmar: boolean;
  fuente: string | null;
  activo: boolean;
  version: number;
  origen: 'panel' | 'carga';
  actualizado_en: Date | string;
}

const SQL_FICHA = `
  SELECT f.*, u.nombre_completo AS actualizado_por_nombre
    FROM servicio_ficha_agente f
    LEFT JOIN usuarios u ON u.id = f.actualizado_por`;

const SQL_SI_PREGUNTAN = `
  SELECT s.*, p.codigo AS servicio_codigo, p.nombre AS servicio_nombre
    FROM agente_si_preguntan s
    LEFT JOIN servicios p ON p.id = s.servicio_id`;

const iso = (v: Date | string): string => new Date(v).toISOString();
const lista = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
const objetoJson = (v: unknown): Record<string, string> =>
  typeof v === 'string' ? (JSON.parse(v) as Record<string, string>) : ((v as Record<string, string> | null) ?? {});

/** Ficha vacía: lo que tiene un servicio al que nadie le ha llenado la ficha. */
export function fichaVacia(): FichaAgenteEntrada {
  return {
    sinonimos: [],
    paraQuien: null,
    sesiones: null,
    duracionServicio: null,
    recuperacionCuidados: null,
    resultados: null,
    duracionEfecto: null,
    contraindicaciones: null,
    ademas: null,
    precioDecible: false,
    codigosCatalogo: [],
    porConfirmar: [],
    pendientesNegocio: [],
    fuentes: {},
  };
}

function fichaDeFila(f: FilaFicha): FichaAgenteEntrada {
  return {
    sinonimos: lista(f.sinonimos),
    paraQuien: f.para_quien,
    sesiones: f.sesiones,
    duracionServicio: f.duracion_servicio,
    recuperacionCuidados: f.recuperacion_cuidados,
    resultados: f.resultados,
    duracionEfecto: f.duracion_efecto,
    contraindicaciones: f.contraindicaciones,
    ademas: f.ademas,
    precioDecible: f.precio_decible === true,
    codigosCatalogo: lista(f.codigos_catalogo),
    porConfirmar: lista(f.por_confirmar).flatMap(c => CAMPO_DE_COLUMNA.get(c) ?? []),
    pendientesNegocio: lista(f.pendientes_negocio),
    fuentes: objetoJson(f.fuentes),
  };
}

/** JSON con las claves de los objetos ordenadas: jsonb no guarda el orden de las claves (`fuentes`). */
function estable(valor: unknown): string {
  if (Array.isArray(valor)) return `[${valor.map(estable).join(',')}]`;
  if (valor && typeof valor === 'object') {
    return `{${Object.keys(valor as Record<string, unknown>).sort().map(k => `${JSON.stringify(k)}:${estable((valor as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(valor ?? null);
}

/** Qué campos cambian de `antes` a `despues` (en las listas el orden cuenta; en los objetos, no). */
function camposCambiados<T extends object>(antes: T, despues: T): string[] {
  return (Object.keys(despues) as (keyof T)[]).filter(k => estable(antes[k]) !== estable(despues[k])).map(String);
}

function vistaTema(f: FilaTema): TemaNegocioVista {
  return {
    id: f.id,
    clave: f.clave,
    categoria: f.categoria,
    tema: f.tema,
    valor: f.valor,
    palabrasClave: lista(f.palabras_clave),
    visibleAgente: f.visible_agente,
    porConfirmar: f.por_confirmar,
    fuente: f.fuente,
    orden: Number(f.orden),
    activo: f.activo,
    version: Number(f.version),
    origen: f.origen,
    actualizadoEn: iso(f.actualizado_en),
  };
}

function entradaDeTema(f: FilaTema): TemaNegocioEntrada {
  const { id: _id, version: _v, origen: _o, actualizadoEn: _a, ...resto } = vistaTema(f);
  return resto;
}

function vistaSiPreguntan(f: FilaSiPreguntan): SiPreguntanVista {
  return {
    id: f.id,
    clave: f.clave,
    tipo: f.tipo,
    pregunta: f.pregunta,
    sinonimos: lista(f.sinonimos),
    respuesta: f.respuesta,
    servicioId: f.servicio_id,
    servicioCodigo: f.servicio_codigo,
    servicioNombre: f.servicio_nombre,
    porConfirmar: f.por_confirmar,
    fuente: f.fuente,
    activo: f.activo,
    version: Number(f.version),
    origen: f.origen,
    actualizadoEn: iso(f.actualizado_en),
  };
}

/** Hasta `max` caracteres sin partir una frase (si la primera ya no cabe, se corta en una palabra). */
function recortar(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  const frases = texto.split(/(?<=[.!?])\s+/);
  let salida = '';
  for (const f of frases) {
    if ((salida ? `${salida} ${f}` : f).length > max) break;
    salida = salida ? `${salida} ${f}` : f;
  }
  return salida || `${texto.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** Campos que entran al `resumen` del agente (sin contraindicaciones:, la IA no juzga quién es apto). */
const CAMPOS_RESUMEN: [keyof ServicioAgente['campos'], string][] = [
  ['paraQuien', 'Para quién'], ['sesiones', 'Sesiones'], ['duracionServicio', 'Tiempo del servicio'],
  ['recuperacionCuidados', 'Recuperación y cuidados'], ['resultados', 'Resultados'], ['duracionEfecto', 'Cuánto dura el efecto'], ['ademas', 'Además'],
];

/** El `resumen` que lee el agente: solo lo confirmado. Nunca vacío (el lector del agente descarta un resultado sin resumen). */
export function resumenAgente(p: Pick<ServicioAgente, 'descripcion' | 'campos'>): string {
  const partes = [p.descripcion ?? '', ...CAMPOS_RESUMEN.flatMap(([c, etiqueta]) => (p.campos[c] ? [`${etiqueta}: ${p.campos[c]!.replace(/\.?$/, '.')}`] : []))].filter(Boolean);
  // 1.200 y no 900 (medido: hasta 19 de 67 fichas pasaban de 900 y perdían sus últimas
  // frases, casi siempre «Cuánto dura el efecto» y «Además»). El agente lee hasta 1.200 (`leerBuscarCatalogo`).
  return recortar(partes.join(' ') || 'El profesional lo explica en la asesoría.', 1_200);
}

const pesos = (n: number): string => `${new Intl.NumberFormat('es-CO').format(n)} COP`;
/** Los precios decibles como texto («1 unidad: 350.000 COP · 2 unidades: 600.000 COP»), o null. Hasta 120 caracteres. */
export function precioTexto(precios: ServicioAgente['precios']): string | null {
  if (!precios?.length) return null;
  const texto = precios.map(p => `${p.descripcion}: ${pesos(p.valorCop)}${p.formaValor === 'por_unidad' ? ` por ${p.unidad}` : ''}`).join(' · ');
  return texto.length <= 120 ? texto : `${texto.slice(0, 119)}…`;
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  return cuerpo as Record<string, unknown>;
}

function simularDe(o: Record<string, unknown>): boolean {
  if (o.simular !== undefined && typeof o.simular !== 'boolean') throw new ErrorValidacion('Revisa la carga.', [{ campo: 'simular', mensaje: 'true o false.' }]);
  return o.simular === true;
}

function esViolacionUnica(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23505';
}

/**
 * Lo que el agente de IA sabe de servicios y del negocio, en el CRM (CATALOGO-AGENTE).
 *
 * Tres caminos, un solo código de escritura (`escribirFicha`, `escribirTema`, `escribirSiPreguntan`), con las mismas
 * validaciones del contrato y la misma auditoría:
 *  · el panel (una persona con sesión y permiso);
 *  · la carga (el script con `CRM_TOKEN_CARGA_CATALOGO`; idempotente: lo que no cambia no se escribe ni se audita);
 *  · la lectura del agente (`GuardiaServicio`): solo servicios activos y que no son de demostración, temas
 *    visibles, lo no confirmado aparte y ningún precio salvo `precio_decible`.
 */
@Injectable()
export class CasosCatalogoAgente {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    // Respuestas rápidas de Chatwoot (184): la carga del catálogo puede cambiar el nombre o el estado de un servicio; se piden actualizar. Opcional para los dobles.
    @Optional() @Inject(SincronizadorRespuestasRapidas) private readonly respuestasRapidas?: Pick<SincronizadorRespuestasRapidas, 'solicitar'> | null,
  ) {}

  //*****************************************//
  //****  Lectura del agente              ****//
  //*****************************************//

  async buscar(q: unknown): Promise<RespuestaBuscarCatalogo> {
    const consulta = typeof q === 'string' ? q.trim() : '';
    if (consulta.length < 2 || consulta.length > 200) {
      throw new ErrorValidacion('Consulta inválida.', [{ campo: 'q', mensaje: 'Entre 2 y 200 caracteres.' }]);
    }
    const cuentaId = await this.cuentaActiva();
    const filas = await this.db.query<{
      id: string; codigo: string; nombre: string; categoria: string; descripcion_publica: string; requiere_asesoria: boolean;
    } & Partial<FilaFicha>>(
      `SELECT p.id, p.codigo, p.nombre, p.categoria, p.descripcion_publica, p.requiere_asesoria,
              f.sinonimos, f.para_quien, f.sesiones, f.duracion_servicio, f.recuperacion_cuidados, f.resultados,
              f.duracion_efecto, f.contraindicaciones, f.ademas, f.por_confirmar, f.pendientes_negocio
         FROM servicios p
         LEFT JOIN servicio_ficha_agente f ON f.servicio_id = p.id
        WHERE p.cuenta_id = $1 AND p.activo AND NOT p.es_demo
        ORDER BY p.nombre`,
      [cuentaId],
    );
    const elegidos = filas.rows
      .map(fila => ({ fila, s: puntaje(consulta, fila.nombre, lista(fila.sinonimos)) }))
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s || a.fila.nombre.localeCompare(b.fila.nombre, 'es'))
      .slice(0, 3)
      .map(x => x.fila);
    const precios = await preciosDeciblesVigentes(this.db, cuentaId, elegidos.map(p => p.id));
    const entradas = await this.db.query<FilaSiPreguntan>(
      `${SQL_SI_PREGUNTAN} WHERE s.cuenta_id = $1 AND s.activo ORDER BY s.pregunta`,
      [cuentaId],
    );
    const servicios: ServicioAgente[] = elegidos.map(p => {
      const pendientes = new Set(lista(p.por_confirmar));
      const campos: ServicioAgente['campos'] = {};
      const porConfirmar: ServicioAgente['porConfirmar'] = {};
      if (pendientes.has('descripcion')) porConfirmar.descripcion = p.descripcion_publica;
      CAMPOS_FICHA_AGENTE.forEach((campo, i) => {
        const valor = (p as Record<string, unknown>)[COLUMNAS_TEXTO[i]!];
        if (typeof valor !== 'string' || !valor) return;
        if (pendientes.has(COLUMNAS_TEXTO[i]!)) porConfirmar[campo] = valor;
        else campos[campo] = valor;
      });
      const preciosDe = precios.get(p.id) ?? null;
      return {
        codigo: p.codigo,
        nombre: p.nombre,
        categoria: p.categoria,
        descripcion: pendientes.has('descripcion') ? null : p.descripcion_publica,
        sinonimos: lista(p.sinonimos),
        requiereAsesoria: p.requiere_asesoria,
        campos,
        porConfirmar,
        pendientesNegocio: lista(p.pendientes_negocio),
        precios: preciosDe,
        precioDecible: precioTexto(preciosDe),
        siPreguntanPor: entradas.rows.filter(e => e.servicio_id === p.id && e.tipo === 'ofrecer').map(e => e.pregunta),
      };
    });
    const palabras = palabrasDe(consulta);
    const siPreguntanPor: SiPreguntanAgente[] = entradas.rows
      .filter(e => [e.pregunta, ...lista(e.sinonimos)].some(t => nombraTermino(palabras, t)))
      .slice(0, 3)
      .map(e => ({
        pregunta: e.pregunta,
        tipo: e.tipo,
        respuesta: e.respuesta,
        // Un servicio inactivo no se ofrece por su nombre.
        servicio: e.servicio_id && filas.rows.some(p => p.id === e.servicio_id) ? e.servicio_nombre : null,
        porConfirmar: e.por_confirmar,
      }));
    return {
      resultados: servicios.map(p => ({ nombre: p.nombre, resumen: resumenAgente(p), precioDecible: p.precioDecible })),
      consulta,
      servicios,
      siPreguntanPor,
    };
  }

  /**
   * Las reglas ACTIVAS del agente (`reglas_agente`, las que el negocio edita en Ajustes › Agente), en su orden. Con
   * `tema`, las que casan con él (por código y texto); sin tema, todas.
   */
  async reglas(tema: unknown): Promise<RespuestaReglasAgente> {
    const texto = typeof tema === 'string' ? tema.trim() : '';
    if (texto.length > 200) throw new ErrorValidacion('Tema inválido.', [{ campo: 'tema', mensaje: 'Hasta 200 caracteres.' }]);
    const cuentaId = await this.cuentaActiva();
    const filas = await this.db.query<{ codigo: string | null; texto: string; bloqueada: boolean; fundamento: string | null }>(
      `SELECT codigo, texto, bloqueada, fundamento FROM reglas_agente WHERE cuenta_id = $1 AND activa ORDER BY orden, creado_en`,
      [cuentaId],
    );
    const temaDe = (codigo: string | null) => (codigo ? codigo.replace(/[_-]+/g, ' ') : 'regla del negocio');
    const elegidas = texto
      ? filas.rows
          .map(f => ({ f, s: puntajeTema(texto, temaDe(f.codigo), [], f.texto) }))
          // Una regla no tiene título ni palabras clave: basta una palabra larga de su texto.
          .filter(x => x.s >= 3)
          .sort((a, b) => b.s - a.s)
          .map(x => x.f)
      : filas.rows;
    return {
      reglas: elegidas.map(f => ({ tema: temaDe(f.codigo), texto: f.texto, bloqueada: f.bloqueada, fundamento: f.fundamento })),
      tema: texto || null,
    };
  }

  async indice(): Promise<RespuestaIndiceCatalogo> {
    const cuentaId = await this.cuentaActiva();
    const filas = await this.db.query<{ nombre: string; categoria: string; descripcion_publica: string | null }>(
      `SELECT nombre, categoria, descripcion_publica FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo ORDER BY categoria, nombre`,
      [cuentaId],
    );
    // la lista completa de lo que el negocio NO hace (las entradas `no_se_hace` activas y confirmadas de
    // «Si preguntan por…»), para el prefijo del agente con IA, que ya no la toma de sus JSON. Con su alternativa si está activa.
    const no = await this.db.query<FilaSiPreguntan>(
      `${SQL_SI_PREGUNTAN} WHERE s.cuenta_id = $1 AND s.activo AND s.tipo = 'no_se_hace' AND NOT s.por_confirmar ORDER BY s.pregunta`,
      [cuentaId],
    );
    const activos = await this.db.query<{ id: string }>(`SELECT id FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo`, [cuentaId]);
    const vigentes = new Set(activos.rows.map(f => f.id));
    return {
      total: filas.rows.length,
      servicios: filas.rows.map(f => ({ nombre: f.nombre, categoria: f.categoria, descripcion: f.descripcion_publica?.trim() ? f.descripcion_publica.trim().slice(0, 220) : null })),
      noSeHace: no.rows.map(e => ({ pregunta: e.pregunta, servicio: e.servicio_id && vigentes.has(e.servicio_id) ? e.servicio_nombre : null })),
    };
  }

  async negocio(tema: unknown, categoria: unknown, limite?: unknown): Promise<RespuestaNegocioAgente> {
    const texto = typeof tema === 'string' ? tema.trim() : '';
    const tope = limite === undefined || limite === '' ? 10 : Number(limite);
    if (!Number.isInteger(tope) || tope < 1 || tope > 20) throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: 'Entre 1 y 20.' }]);
    if (texto.length > 200) throw new ErrorValidacion('Tema inválido.', [{ campo: 'tema', mensaje: 'Hasta 200 caracteres.' }]);
    let filtro: CategoriaTemaNegocio | null = null;
    if (categoria !== undefined && categoria !== '') {
      if (typeof categoria !== 'string' || !(CATEGORIAS_TEMA_NEGOCIO as readonly string[]).includes(categoria)) {
        throw new ErrorValidacion('Categoría inválida.', [{ campo: 'categoria', mensaje: `Una de: ${CATEGORIAS_TEMA_NEGOCIO.join(', ')}.` }]);
      }
      filtro = categoria as CategoriaTemaNegocio;
    }
    const cuentaId = await this.cuentaActiva();
    const filas = await this.db.query<FilaTema>(
      `SELECT * FROM negocio_temas_agente
        WHERE cuenta_id = $1 AND activo AND visible_agente AND ($2::text IS NULL OR categoria = $2)
        ORDER BY array_position(ARRAY['datos_negocio','reglas_servicios','pregunta_frecuente']::text[], categoria::text), orden, tema`,
      [cuentaId, filtro],
    );
    const elegidas = texto
      ? filas.rows
          .map(f => ({ f, s: puntajeTema(texto, f.tema, lista(f.palabras_clave), f.valor) }))
          .filter(x => x.s >= 6)
          .sort((a, b) => b.s - a.s)
          .slice(0, tope)
          .map(x => x.f)
      : filas.rows;
    return {
      // Lo que lee el agente: sin lo «por confirmar» (su forma no lo distingue y lo afirmaría).
      datos: elegidas.filter(f => !f.por_confirmar).map(f => ({ tema: f.tema, valor: recortar(f.valor, 800) })), //  (E9): 800 y no 600
      tema: texto || null,
      temas: elegidas.map(f => ({ clave: f.clave, categoria: f.categoria, tema: f.tema, valor: f.valor, porConfirmar: f.por_confirmar })),
    };
  }

  //*****************************************//
  //****  Panel                           ****//
  //*****************************************//

  async verFicha(contexto: Contexto, servicioId: string): Promise<FichaAgenteVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.servicioDe(cuentaId, servicioId);
    return this.vistaFicha(cuentaId, servicioId);
  }

  async guardarFicha(contexto: Contexto, servicioId: string, cuerpo: unknown): Promise<FichaAgenteVista> {
    const cuentaId = exigirCuenta(contexto);
    await this.servicioDe(cuentaId, servicioId);
    const validado = validarFichaAgente(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la ficha.', validado.detalles);
    const actual = await this.fichaActual(cuentaId, servicioId);
    // Encender o apagar «el agente puede decir el precio» es de quien administra «Servicios» (la ruta lo exige).
    await this.escribirFicha(this.quienDe(contexto, cuentaId), servicioId, validado.valor, actual, false);
    return this.vistaFicha(cuentaId, servicioId);
  }

  async listarTemas(contexto: Contexto): Promise<{ items: TemaNegocioVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<FilaTema>(`SELECT * FROM negocio_temas_agente WHERE cuenta_id = $1 ORDER BY categoria, orden, tema`, [cuentaId]);
    return { items: filas.rows.map(vistaTema) };
  }

  async guardarTema(contexto: Contexto, cuerpo: unknown, id?: string): Promise<TemaNegocioVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = validarTemaNegocio(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el tema.', validado.detalles);
    let actual: FilaTema | null = null;
    if (id) {
      actual = await this.temaPorId(cuentaId, id);
      if (!actual) throw new ErrorNoEncontrado('No encontramos ese tema.');
    } else if (await this.temaPorClave(cuentaId, validado.valor.clave)) {
      throw new ErrorConflicto('Ya hay un tema con esa clave.', [{ campo: 'clave', mensaje: 'Clave ya usada.' }]);
    }
    const r = await this.escribirTema(this.quienDe(contexto, cuentaId), validado.valor, actual, false);
    return vistaTema((await this.temaPorId(cuentaId, r.id!))!);
  }

  async listarSiPreguntan(contexto: Contexto): Promise<{ items: SiPreguntanVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<FilaSiPreguntan>(`${SQL_SI_PREGUNTAN} WHERE s.cuenta_id = $1 ORDER BY s.tipo, s.pregunta`, [cuentaId]);
    return { items: filas.rows.map(vistaSiPreguntan) };
  }

  async guardarSiPreguntan(contexto: Contexto, cuerpo: unknown, id?: string): Promise<SiPreguntanVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = validarSiPreguntan(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la entrada.', validado.detalles);
    let actual: FilaSiPreguntan | null = null;
    if (id) {
      actual = await this.siPreguntanPorId(cuentaId, id);
      if (!actual) throw new ErrorNoEncontrado('No encontramos esa entrada.');
    } else if (await this.siPreguntanPorClave(cuentaId, validado.valor.clave)) {
      throw new ErrorConflicto('Ya hay una entrada con esa clave.', [{ campo: 'clave', mensaje: 'Clave ya usada.' }]);
    }
    const servicioId = await this.servicioPorCodigoONombre(cuentaId, validado.valor.servicioCodigo, null);
    if (validado.valor.servicioCodigo && !servicioId) {
      throw new ErrorValidacion('Revisa la entrada.', [{ campo: 'servicioCodigo', mensaje: 'No hay un servicio con ese código.' }]);
    }
    const r = await this.escribirSiPreguntan(this.quienDe(contexto, cuentaId), validado.valor, servicioId, actual, false);
    return vistaSiPreguntan((await this.siPreguntanPorId(cuentaId, r.id!))!);
  }

  //*****************************************//
  //****  Carga (script, credencial)      ****//
  //*****************************************//

  /**
   * Crea o actualiza un servicio y su ficha. El servicio pasa por `ValidadorServicio`, el mismo del
   * formulario de Servicios; la ficha, por `validarFichaAgente`, el mismo del panel. Se busca por código y, si no
   * está, por nombre (sin tildes ni mayúsculas): así no duplica lo que alguien ya creó a mano con otro código.
   * Nunca toca el precio de referencia ni `precio_decible` (eso es del panel, con permiso de precios).
   */
  async cargarServicio(cuerpo: unknown): Promise<ResultadoCarga> {
    const o = objeto(cuerpo);
    const simular = simularDe(o);
    const base = new ValidadorServicio().validar({ ...objetoOVacio(o.servicio), precioReferenciaCop: 0 });
    const ficha = validarFichaAgente(o.ficha);
    const detalles: DetalleCampo[] = [
      ...base.detalles.map(d => ({ campo: `servicio.${d.campo}`, mensaje: d.mensaje })),
      ...ficha.detalles.map(d => ({ campo: `ficha.${d.campo}`, mensaje: d.mensaje })),
    ];
    if (ficha.valor?.precioDecible) detalles.push({ campo: 'ficha.precioDecible', mensaje: 'La carga no enciende precios: eso se decide en el panel.' });
    if (!base.valor || !ficha.valor || detalles.length) throw new ErrorValidacion('Revisa el servicio.', detalles);
    const cuentaId = await this.cuentaActiva();
    const quien: Quien = { cuentaId, actorId: null, solicitudId: randomUUID(), origen: 'carga' };
    const p = base.valor;

    const existentes = await this.db.query<{
      id: string; codigo: string; nombre: string; categoria: string; descripcion_publica: string; requiere_asesoria: boolean; activo: boolean;
    }>(
      `SELECT id, codigo, nombre, categoria, descripcion_publica, requiere_asesoria, activo FROM servicios WHERE cuenta_id = $1 AND NOT es_demo`,
      [cuentaId],
    );
    const existente =
      existentes.rows.find(e => e.codigo === p.codigo) ?? existentes.rows.find(e => comparable(e.nombre) === comparable(p.nombre)) ?? null;

    let accion: AccionCarga = 'sin_cambios';
    let id = existente?.id ?? null;
    const cambios: string[] = [];
    if (!existente) {
      accion = 'creado';
      if (!simular) {
        id = randomUUID();
        try {
          await this.db.query(
            `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, requiere_asesoria, activo)
             VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8)`,
            [id, cuentaId, p.codigo, p.nombre, p.categoria, p.descripcionPublica, p.requiereAsesoria, p.activo],
          );
        } catch (error) {
          if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe ese código. Usa otro.', [{ campo: 'servicio.codigo', mensaje: 'Código ya usado.' }]);
          throw error;
        }
        await this.auditor.registrar({
          cuentaId, actorId: null, accion: 'servicio_creado', recurso: 'servicio', recursoId: id, solicitudId: quien.solicitudId,
          despues: { codigo: p.codigo, categoria: p.categoria, activo: p.activo, requiereAsesoria: p.requiereAsesoria, origen: 'carga' },
        });
      }
    } else {
      const antes = { nombre: existente.nombre, categoria: existente.categoria, descripcionPublica: existente.descripcion_publica, requiereAsesoria: existente.requiere_asesoria, activo: existente.activo };
      const despues = { nombre: p.nombre, categoria: p.categoria, descripcionPublica: p.descripcionPublica, requiereAsesoria: p.requiereAsesoria, activo: p.activo };
      cambios.push(...camposCambiados(antes, despues));
      if (cambios.length) {
        accion = 'actualizado';
        if (!simular) {
          await this.db.query(
            `UPDATE servicios SET nombre=$3, categoria=$4, descripcion_publica=$5, requiere_asesoria=$6, activo=$7 WHERE id=$1 AND cuenta_id=$2`,
            [existente.id, cuentaId, p.nombre, p.categoria, p.descripcionPublica, p.requiereAsesoria, p.activo],
          );
          await this.auditor.registrar({
            cuentaId, actorId: null, accion: 'servicio_actualizado', recurso: 'servicio', recursoId: existente.id, solicitudId: quien.solicitudId,
            despues: { codigo: existente.codigo, cambios, origen: 'carga' },
          });
          if (cambios.includes('nombre') || cambios.includes('activo')) await this.respuestasRapidas?.solicitar(cuentaId, 'carga del catálogo');
        }
      }
    }

    const actual = id ? await this.fichaActual(cuentaId, id) : null;
    // La carga respeta lo que el negocio decidió sobre el precio.
    // La carga no enciende precios.
    const datosFicha: FichaAgenteEntrada = {
      ...ficha.valor,
      precioDecible: actual?.precioDecible ?? false,
    };
    const rFicha = id
      ? await this.escribirFicha(quien, id, datosFicha, actual, simular)
      : { accion: 'creado' as AccionCarga, cambios: [] as string[] };
    if (accion === 'sin_cambios' && rFicha.accion !== 'sin_cambios') accion = 'actualizado';
    cambios.push(...rFicha.cambios.map(c => `ficha.${c}`));
    return { accion, id: simular && !existente ? null : id, cambios: accion === 'creado' ? [] : cambios, simulado: simular };
  }

  async cargarTema(cuerpo: unknown): Promise<ResultadoCarga> {
    const o = objeto(cuerpo);
    const simular = simularDe(o);
    const validado = validarTemaNegocio(o.tema);
    if (!validado.valor) throw new ErrorValidacion('Revisa el tema.', validado.detalles.map(d => ({ campo: `tema.${d.campo}`, mensaje: d.mensaje })));
    const cuentaId = await this.cuentaActiva();
    const actual = await this.temaPorClave(cuentaId, validado.valor.clave);
    return this.escribirTema({ cuentaId, actorId: null, solicitudId: randomUUID(), origen: 'carga' }, validado.valor, actual, simular);
  }

  async cargarSiPreguntan(cuerpo: unknown): Promise<ResultadoCarga> {
    const o = objeto(cuerpo);
    const simular = simularDe(o);
    const entrada = objetoOVacio(o.entrada);
    const validado = validarSiPreguntan(entrada);
    if (!validado.valor) throw new ErrorValidacion('Revisa la entrada.', validado.detalles.map(d => ({ campo: `entrada.${d.campo}`, mensaje: d.mensaje })));
    const nombre = typeof entrada.servicioNombre === 'string' ? entrada.servicioNombre : null;
    const cuentaId = await this.cuentaActiva();
    const servicioId = await this.servicioPorCodigoONombre(cuentaId, validado.valor.servicioCodigo, nombre);
    // En una simulación sobre una base vacía el servicio aún no existe: no es un error.
    if ((validado.valor.servicioCodigo || nombre) && !servicioId && !simular) {
      throw new ErrorValidacion('Revisa la entrada.', [{ campo: 'entrada.servicioCodigo', mensaje: 'No hay un servicio con ese código ni con ese nombre: cárgalo antes.' }]);
    }
    const actual = await this.siPreguntanPorClave(cuentaId, validado.valor.clave);
    return this.escribirSiPreguntan({ cuentaId, actorId: null, solicitudId: randomUUID(), origen: 'carga' }, validado.valor, servicioId, actual, simular);
  }

  /** Cuánto hay cargado (para el informe del script). */
  async resumenCarga(): Promise<{
    serviciosActivos: number; serviciosInactivos: number; fichas: number; temas: number; temasVisibles: number; siPreguntan: number;
    servicios: { codigo: string; nombre: string; activo: boolean; conFicha: boolean }[];
  }> {
    const cuentaId = await this.cuentaActiva();
    const r = await this.db.query<Record<string, number>>(
      `SELECT
         (SELECT count(*)::int FROM servicios WHERE cuenta_id = $1 AND NOT es_demo AND activo) AS activos,
         (SELECT count(*)::int FROM servicios WHERE cuenta_id = $1 AND NOT es_demo AND NOT activo) AS inactivos,
         (SELECT count(*)::int FROM servicio_ficha_agente WHERE cuenta_id = $1) AS fichas,
         (SELECT count(*)::int FROM negocio_temas_agente WHERE cuenta_id = $1) AS temas,
         (SELECT count(*)::int FROM negocio_temas_agente WHERE cuenta_id = $1 AND activo AND visible_agente) AS visibles,
         (SELECT count(*)::int FROM agente_si_preguntan WHERE cuenta_id = $1) AS si_preguntan`,
      [cuentaId],
    );
    const f = r.rows[0] ?? {};
    const lista = await this.db.query<{ codigo: string; nombre: string; activo: boolean; con_ficha: boolean }>(
      `SELECT p.codigo, p.nombre, p.activo, (f.servicio_id IS NOT NULL) AS con_ficha
         FROM servicios p LEFT JOIN servicio_ficha_agente f ON f.servicio_id = p.id
        WHERE p.cuenta_id = $1 AND NOT p.es_demo ORDER BY p.nombre`,
      [cuentaId],
    );
    return {
      servicios: lista.rows.map(x => ({ codigo: x.codigo, nombre: x.nombre, activo: x.activo, conFicha: x.con_ficha })),
      serviciosActivos: Number(f.activos ?? 0),
      serviciosInactivos: Number(f.inactivos ?? 0),
      fichas: Number(f.fichas ?? 0),
      temas: Number(f.temas ?? 0),
      temasVisibles: Number(f.visibles ?? 0),
      siPreguntan: Number(f.si_preguntan ?? 0),
    };
  }

  //*****************************************//
  //****  Escritura común                 ****//
  //*****************************************//

  private async escribirFicha(
    quien: Quien,
    servicioId: string,
    datos: FichaAgenteEntrada,
    actual: FichaAgenteEntrada | null,
    simular: boolean,
  ): Promise<{ accion: AccionCarga; cambios: string[] }> {
    const cambios = actual ? camposCambiados(actual, datos) : [];
    if (actual && !cambios.length) return { accion: 'sin_cambios', cambios };
    if (simular) return { accion: actual ? 'actualizado' : 'creado', cambios };
    const textos = CAMPOS_FICHA_AGENTE.map(c => datos[c]);
    const porConfirmar = datos.porConfirmar.map(c => COLUMNA_CAMPO_AGENTE[c]);
    const valores = [
      servicioId, quien.cuentaId, datos.sinonimos, ...textos, datos.precioDecible, datos.codigosCatalogo, porConfirmar,
      datos.pendientesNegocio, JSON.stringify(datos.fuentes), quien.origen, quien.actorId,
    ];
    if (!actual) {
      await this.db.query(
        `INSERT INTO servicio_ficha_agente (servicio_id, cuenta_id, sinonimos, ${COLUMNAS_TEXTO.join(', ')}, precio_decible,
           codigos_catalogo, por_confirmar, pendientes_negocio, fuentes, origen, actualizado_por)
         VALUES ($1,$2,$3::text[],$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::text[],$14::text[],$15::text[],$16::jsonb,$17,$18)`,
        valores,
      );
    } else {
      await this.db.query(
        `UPDATE servicio_ficha_agente
            SET sinonimos=$3::text[], ${COLUMNAS_TEXTO.map((c, i) => `${c}=$${i + 4}`).join(', ')}, precio_decible=$12,
                codigos_catalogo=$13::text[], por_confirmar=$14::text[], pendientes_negocio=$15::text[], fuentes=$16::jsonb,
                origen=$17, actualizado_por=$18, version = version + 1
          WHERE servicio_id=$1 AND cuenta_id=$2`,
        valores,
      );
    }
    await this.auditor.registrar({
      cuentaId: quien.cuentaId, actorId: quien.actorId, accion: actual ? 'ficha_agente_editada' : 'ficha_agente_creada',
      recurso: 'servicio_ficha_agente', recursoId: servicioId, solicitudId: quien.solicitudId,
      antes: actual ? Object.fromEntries(cambios.map(c => [c, (actual as unknown as Record<string, unknown>)[c]])) : null,
      despues: { ...Object.fromEntries((actual ? cambios : Object.keys(datos)).map(c => [c, (datos as unknown as Record<string, unknown>)[c]])), origen: quien.origen },
    });
    return { accion: actual ? 'actualizado' : 'creado', cambios };
  }

  private async escribirTema(quien: Quien, datos: TemaNegocioEntrada, actual: FilaTema | null, simular: boolean): Promise<ResultadoCarga> {
    const cambios = actual ? camposCambiados(entradaDeTema(actual), datos) : [];
    if (actual && !cambios.length) return { accion: 'sin_cambios', id: actual.id, cambios, simulado: simular };
    if (simular) return { accion: actual ? 'actualizado' : 'creado', id: actual?.id ?? null, cambios, simulado: true };
    const id = actual?.id ?? randomUUID();
    const valores = [
      id, quien.cuentaId, datos.clave, datos.categoria, datos.tema, datos.valor, datos.palabrasClave, datos.visibleAgente, datos.porConfirmar,
      datos.fuente, datos.orden, datos.activo, quien.origen, quien.actorId,
    ];
    try {
      if (!actual) {
        await this.db.query(
          `INSERT INTO negocio_temas_agente (id, cuenta_id, clave, categoria, tema, valor, palabras_clave, visible_agente, por_confirmar, fuente, orden, activo, origen, actualizado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,$14)`,
          valores,
        );
      } else {
        await this.db.query(
          `UPDATE negocio_temas_agente SET clave=$3, categoria=$4, tema=$5, valor=$6, palabras_clave=$7::text[], visible_agente=$8, por_confirmar=$9,
                  fuente=$10, orden=$11, activo=$12, origen=$13, actualizado_por=$14, version = version + 1
            WHERE id=$1 AND cuenta_id=$2`,
          valores,
        );
      }
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya hay un tema con esa clave.', [{ campo: 'clave', mensaje: 'Clave ya usada.' }]);
      throw error;
    }
    await this.auditor.registrar({
      cuentaId: quien.cuentaId, actorId: quien.actorId, accion: actual ? 'tema_negocio_agente_editado' : 'tema_negocio_agente_creado',
      recurso: 'negocio_tema_agente', recursoId: id, solicitudId: quien.solicitudId,
      antes: actual ? Object.fromEntries(cambios.map(c => [c, (entradaDeTema(actual) as unknown as Record<string, unknown>)[c]])) : null,
      despues: { ...Object.fromEntries((actual ? cambios : Object.keys(datos)).map(c => [c, (datos as unknown as Record<string, unknown>)[c]])), origen: quien.origen },
    });
    return { accion: actual ? 'actualizado' : 'creado', id, cambios, simulado: false };
  }

  private async escribirSiPreguntan(
    quien: Quien,
    datos: SiPreguntanEntrada,
    servicioId: string | null,
    actual: FilaSiPreguntan | null,
    simular: boolean,
  ): Promise<ResultadoCarga> {
    const comparar = (d: Omit<SiPreguntanEntrada, 'servicioCodigo'>, procId: string | null) => ({
      clave: d.clave, tipo: d.tipo, pregunta: d.pregunta, sinonimos: d.sinonimos, respuesta: d.respuesta, servicioId: procId,
      porConfirmar: d.porConfirmar, fuente: d.fuente, activo: d.activo,
    });
    const nuevo = comparar(datos, servicioId);
    const cambios = actual ? camposCambiados(comparar({ ...vistaSiPreguntan(actual) }, actual.servicio_id), nuevo) : [];
    if (actual && !cambios.length) return { accion: 'sin_cambios', id: actual.id, cambios, simulado: simular };
    if (simular) return { accion: actual ? 'actualizado' : 'creado', id: actual?.id ?? null, cambios, simulado: true };
    const id = actual?.id ?? randomUUID();
    const valores = [
      id, quien.cuentaId, datos.clave, datos.tipo, datos.pregunta, datos.sinonimos, datos.respuesta, servicioId, datos.porConfirmar,
      datos.fuente, datos.activo, quien.origen, quien.actorId,
    ];
    try {
      if (!actual) {
        await this.db.query(
          `INSERT INTO agente_si_preguntan (id, cuenta_id, clave, tipo, pregunta, sinonimos, respuesta, servicio_id, por_confirmar, fuente, activo, origen, actualizado_por)
           VALUES ($1,$2,$3,$4,$5,$6::text[],$7,$8,$9,$10,$11,$12,$13)`,
          valores,
        );
      } else {
        await this.db.query(
          `UPDATE agente_si_preguntan SET clave=$3, tipo=$4, pregunta=$5, sinonimos=$6::text[], respuesta=$7, servicio_id=$8, por_confirmar=$9,
                  fuente=$10, activo=$11, origen=$12, actualizado_por=$13, version = version + 1
            WHERE id=$1 AND cuenta_id=$2`,
          valores,
        );
      }
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya hay una entrada con esa clave.', [{ campo: 'clave', mensaje: 'Clave ya usada.' }]);
      throw error;
    }
    await this.auditor.registrar({
      cuentaId: quien.cuentaId, actorId: quien.actorId, accion: actual ? 'si_preguntan_agente_editado' : 'si_preguntan_agente_creado',
      recurso: 'agente_si_preguntan', recursoId: id, solicitudId: quien.solicitudId,
      despues: { ...Object.fromEntries((actual ? cambios : Object.keys(nuevo)).map(c => [c, (nuevo as Record<string, unknown>)[c]])), origen: quien.origen },
    });
    return { accion: actual ? 'actualizado' : 'creado', id, cambios, simulado: false };
  }

  //*****************************************//
  //****  Apoyo                           ****//
  //*****************************************//

  private quienDe(contexto: Contexto, cuentaId: string): Quien {
    return { cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId, origen: 'panel' };
  }

  private async servicioDe(cuentaId: string, id: string): Promise<void> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese servicio.');
    const r = await this.db.query(`SELECT 1 FROM servicios WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if (!r.rows.length) throw new ErrorNoEncontrado('No encontramos ese servicio.');
  }

  private async fichaActual(cuentaId: string, servicioId: string): Promise<FichaAgenteEntrada | null> {
    const r = await this.db.query<FilaFicha>(`${SQL_FICHA} WHERE f.servicio_id = $1 AND f.cuenta_id = $2`, [servicioId, cuentaId]);
    return r.rows[0] ? fichaDeFila(r.rows[0]) : null;
  }

  private async vistaFicha(cuentaId: string, servicioId: string): Promise<FichaAgenteVista> {
    const r = await this.db.query<FilaFicha>(`${SQL_FICHA} WHERE f.servicio_id = $1 AND f.cuenta_id = $2`, [servicioId, cuentaId]);
    const f = r.rows[0];
    if (!f) return { ...fichaVacia(), servicioId, version: 0, origen: 'panel', actualizadoPor: null, actualizadoEn: null };
    return { ...fichaDeFila(f), servicioId, version: Number(f.version), origen: f.origen, actualizadoPor: f.actualizado_por_nombre, actualizadoEn: iso(f.actualizado_en) };
  }

  private async temaPorId(cuentaId: string, id: string): Promise<FilaTema | null> {
    if (!ES_UUID.test(id)) return null;
    return (await this.db.query<FilaTema>(`SELECT * FROM negocio_temas_agente WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId])).rows[0] ?? null;
  }

  private async temaPorClave(cuentaId: string, clave: string): Promise<FilaTema | null> {
    return (await this.db.query<FilaTema>(`SELECT * FROM negocio_temas_agente WHERE clave = $1 AND cuenta_id = $2`, [clave, cuentaId])).rows[0] ?? null;
  }

  private async siPreguntanPorId(cuentaId: string, id: string): Promise<FilaSiPreguntan | null> {
    if (!ES_UUID.test(id)) return null;
    return (await this.db.query<FilaSiPreguntan>(`${SQL_SI_PREGUNTAN} WHERE s.id = $1 AND s.cuenta_id = $2`, [id, cuentaId])).rows[0] ?? null;
  }

  private async siPreguntanPorClave(cuentaId: string, clave: string): Promise<FilaSiPreguntan | null> {
    return (await this.db.query<FilaSiPreguntan>(`${SQL_SI_PREGUNTAN} WHERE s.clave = $1 AND s.cuenta_id = $2`, [clave, cuentaId])).rows[0] ?? null;
  }

  private async servicioPorCodigoONombre(cuentaId: string, codigo: string | null, nombre: string | null): Promise<string | null> {
    if (!codigo && !nombre) return null;
    const filas = await this.db.query<{ id: string; codigo: string; nombre: string }>(
      `SELECT id, codigo, nombre FROM servicios WHERE cuenta_id = $1 AND NOT es_demo`,
      [cuentaId],
    );
    return (
      (codigo ? filas.rows.find(f => f.codigo === codigo) : undefined) ??
      (nombre ? filas.rows.find(f => comparable(f.nombre) === comparable(nombre)) : undefined)
    )?.id ?? null;
  }

  /** La cuenta del negocio: la misma regla que `CasosAgenteInterno` (la primera activa). */
  private async cuentaActiva(): Promise<string> {
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const id = fila.rows[0]?.id;
    if (!id) throw new ErrorNoEncontrado('No hay ningún negocio activo.');
    return id;
  }
}

function objetoOVacio(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}
