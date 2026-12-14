import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  PERMISO_PIPELINE,
  type BloqueoEliminarPipeline,
  type CodigoPermiso,
  type EliminacionPipelineVista,
  type EquipoPipeline,
  type EtapaPipelineVista,
  type NivelLead,
  type PipelineChatwootVista,
  type PipelineEliminadoVista,
  type PipelineVista,
  type PosicionActual,
  type ResultadoEtapa,
  type ResultadoMovimiento,
  type PaginaColumnaTablero,
  type TableroPipeline,
  type TarjetaPipeline,
  type TipoPersonaPipeline,
  type UbicacionPersonaPipelineVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { ambitoDeRuta, exigirVisible as exigirVisibleCrm, sqlPropio, type Ambito } from '../../nucleo/ambito-propios';
import { validarConversacionId } from '../chatwoot-app/reglas';
import { conversacionesDePersona, indiceDeConversaciones, lineasDeConversaciones, lineasDelCrm, personasDeLinea, type IndiceConversaciones } from '../crm/lineas-de-persona';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { ETIQUETA_CITA_AGENDADA } from '../meta-capi/reglas-meta-capi';
import { exigirCuenta } from '../exigir';
import { accionesEncendidas, encolarAccionesDeEtapa } from './acciones-etapa';
import { soltarTemperaturaPorCambioDeEtapa } from '../scoring/temperatura-manual';
import { PersonaDeConversacion, type PersonaPipeline } from './persona-de-conversacion';
import {
  LIMITES,
  cuerpoObjeto,
  desdeEtapa,
  exigirRn303,
  idDeCampo,
  idValido,
  limiteTablero,
  tipoPersona,
  validarCrearEtapa,
  validarCrearPipeline,
  validarEditarEtapa,
  validarEditarPipeline,
  validarOrdenEtapas,
} from './validar-pipeline';
import { pipelineVisible, visibleChatwootSql, visibleParaEquiposDeSql, visibleSql } from './visibilidad-equipos';

const DIA_MS = 86_400_000;

interface FilaPipeline {
  id: string;
  nombre: string;
  descripcion: string | null;
  equipo: EquipoPipeline;
  tipo_persona: TipoPersonaPipeline;
  activo: boolean;
  orden: number;
}

interface FilaEtapa {
  id: string;
  pipeline_id: string;
  nombre: string;
  orden: number;
  color: string;
  provisional: boolean;
  resultado: ResultadoEtapa | null;
}

interface FilaTarjeta {
  etapa_id: string;
  lead_id: string | null;
  cliente_id: string | null;
  movido_en: Date | string;
  nombre_lead: string | null;
  nombres_cliente: string | null;
  apellido_cliente: string | null;
  nivel: NivelLead | null;
  /** 057: false si la colocó el motor automático. */
  fijada_a_mano: boolean | null;
  /** Para las líneas de WhatsApp de la tarjeta. */
  hash_lead?: string | null;
  hash_cliente?: string | null;
}

/** quién escribió por la línea elegida en el filtro «Línea» del tablero (`personasDeLinea`). */
interface FiltroLinea {
  hashes: string[];
  fichas: string[];
}

/**
 * La persona de la posición escribió por la línea: su teléfono es uno de `hashes` o su ficha es una de `fichas` (los
 * parámetros `text[]` de la consulta).
 */
function sqlDeLaLinea(hashes: string, fichas: string): string {
  return `(l.telefono_hash = ANY(${hashes}::text[]) OR pa.telefono_hash = ANY(${hashes}::text[])
           OR pos.lead_id::text = ANY(${fichas}::text[]) OR pos.cliente_id::text = ANY(${fichas}::text[]))`;
}

/** Con qué ámbito se ven las tarjetas del tablero: el de Leads o Clientes de quien mira (`ambito-propios.ts`). */
interface AlcancePersonas {
  ambito: Ambito;
  usuarioId: string | null;
}

const TODAS_LAS_PERSONAS: AlcancePersonas = { ambito: 'todos', usuarioId: null };

/**
 * La persona de la posición (`l` o `pa`) se ve con `alcance`: con «todos», siempre; con «propios», si es suya según la
 * regla del CRM (`sqlPropio`). `usuario` es el parámetro con el id de quien mira (puede ser nulo con «todos»).
 */
function sqlPersonaVisible(alcance: AlcancePersonas, cuenta: string, usuario: string): string {
  if (alcance.ambito === 'todos') return `(${usuario} IS NULL OR TRUE)`;
  return `((pos.lead_id IS NOT NULL AND ${sqlPropio('lead', 'l', cuenta, usuario)})
           OR (pos.cliente_id IS NOT NULL AND ${sqlPropio('cliente', 'pa', cuenta, usuario)}))`;
}

/** `?linea=` del tablero: el id de la bandeja de Chatwoot; vacío, todas. */
function lineaDeConsulta(crudo: unknown): number | null {
  if (crudo === undefined || crudo === null || crudo === '') return null;
  const texto = String(crudo);
  if (!/^[1-9]\d{0,9}$/.test(texto)) throw new ErrorValidacion('Revisa la línea.', [{ campo: 'linea', mensaje: 'El número de la línea.' }]);
  return Number(texto);
}

/** PIPELINE-AUTO (057): `automatico`, el motor de `pipeline-automatico.ts`. */
type Origen = 'panel' | 'chatwoot' | 'automatico';

/**
 * quien mira o mueve desde el «Pipeline» del menú de Chatwoot.
 * No tiene sesión del CRM: la tiene en Chatwoot, y el CRM la comprueba contra
 * Chatwoot antes de llamar aquí (`modulos/pipeline-chatwoot/`). El rol y los
 * equipos salen de Chatwoot, nunca del navegador.
 */
export interface MiradaChatwoot {
  /** Usuario de Chatwoot (para la auditoría; nunca su nombre). */
  usuarioId: number;
  /** Administrador de Chatwoot: ve y mueve en todos los pipelines de la cuenta. */
  administrador: boolean;
  /** Si no administra: las áreas que sus equipos de Chatwoot le abren (`visibleChatwootSql`). */
  areas: readonly EquipoPipeline[];
}

/**
 * Quién mueve: una persona con su sesión del CRM, una regla de etiqueta (R2
 *), sin persona detrás, alguien desde el menú de Chatwoot (R3
 * ) o el motor automático (PIPELINE-AUTO), con la regla
 * que lo decidió. Solo el motor deja la posición sin fijar (`fijada_a_mano`).
 */
type QuienMueve =
  | { tipo: 'persona'; contexto: Contexto }
  | { tipo: 'regla'; reglaId: string; etiqueta: string; cadena: readonly string[] }
  | { tipo: 'chatwoot'; mirada: MiradaChatwoot; vista?: 'ficha_chatwoot' }
  | { tipo: 'automatico'; regla: string; soloSiAutomatica: boolean }
  // un disparador por mensaje o por condición (`motor-disparadores.ts`), sin sesión de nadie.
  | { tipo: 'disparador'; disparadorId: string; disparadorNombre?: string | null };

/** La base o un cliente dentro de una transacción. */
interface Consultable {
  query<T extends QueryResultRow>(texto: string, params?: unknown[]): Promise<QueryResult<T>>;
}

const ES_VIOLACION_UNICA = (error: unknown) => (error as { code?: string } | null)?.code === '23505';
const ES_VIOLACION_FORANEA = (error: unknown) => (error as { code?: string } | null)?.code === '23503';

/**
 * El pipeline de las asesoras (opciones 1 y 4).
 *
 * Pipelines por equipo y tipo de persona, con etapas que los
 * administradores crean, renombran, reordenan y borran. Borrar una
 *   etapa con personas exige elegir la etapa destino: nunca se pierde a nadie.
 * Eliminar un pipeline, igual: sus personas pasan a otro pipeline.
 * - El tablero y el movimiento de una persona entre etapas, con historial
 *   (`pipeline_movimientos`) y auditoría.
 * - Una persona está en un solo pipeline a la vez (v-07, migración 030):
 *   llevarla a una etapa de otro pipeline la traslada, en una transacción.
 * - Lo mismo para la Dashboard App de Chatwoot: la persona la resuelve el
 *   servidor a partir del número de la conversación, nunca un id del iframe.
 *
 * Visibilidad por equipo (CIERRE, migración 032): quien no
 *   administra solo ve y mueve en los pipelines sin equipos o de sus equipos
 *   (`visibilidad-equipos.ts`), en el panel, en la API (404) y en Chatwoot.
 * Acciones al entrar en una etapa (opción 5): con
 *   `CRM_PIPELINE_ACCIONES=encendido`, un movimiento encola las acciones
 *   activas de la etapa destino EN SU MISMA TRANSACCIÓN; las ejecuta después
 * `ejecutor-acciones-pipeline.ts`. Apagado por defecto (hasta): no
 *   se encola nada. Este caso no escribe en Chatwoot.
 *
 * Cada caso vuelve a comprobar su permiso además de la guardia (como
 * `CasosCuentas`): un caso llamado desde otro sitio no se salta la matriz.
 */
@Injectable()
export class CasosPipelineAsesoras {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(PersonaDeConversacion) private readonly personas: PersonaDeConversacion,
    // la línea de WhatsApp de cada tarjeta y el filtro «Línea» (la foto en memoria del sincronizador).
    // Opcional: sin él (las pruebas que no lo necesitan) el tablero sale como antes.
    @Optional() @Inject(SincronizadorChatwoot)
    private readonly sincronizador?: Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'nombreBandeja'> | null,
  ) {}

  //********************************//
  //****  Pipelines y etapas  ****//
  //********************************//

  /** Los pipelines de la cuenta con sus etapas. Quien no administra ve solo los activos. */
  async listar(contexto: Contexto): Promise<PipelineVista[]> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const todos = await this.puede(contexto, PERMISO_PIPELINE.administrar);
    // Quien no administra: solo los activos que puede ver por equipo.
    const pipelines = await this.db.query<FilaPipeline>(
      `SELECT p.id, p.nombre, p.descripcion, p.equipo, p.tipo_persona, p.activo, p.orden FROM pipelines p
       WHERE p.cuenta_id = $1 ${todos ? '' : `AND p.activo AND ${visibleSql('p', '$2')}`}
       ORDER BY p.orden, lower(p.nombre)`,
      todos ? [cuentaId] : [cuentaId, contexto.actor.id],
    );
    return this.conEtapas(pipelines.rows);
  }

  /**
   * Crea un pipeline. Con `etapas` (el modal de crear), el pipeline y sus
   * etapas, en el orden del arreglo, van en UNA transacción: si algo falla, no
   * queda nada. Sin `etapas`, nace vacío, como siempre.
   */
  async crearPipeline(contexto: Contexto, cuerpo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const { etapas, ...datos } = validarCrearPipeline(cuerpo);
    const id = randomUUID();
    const insertarPipeline = `INSERT INTO pipelines (id, cuenta_id, nombre, descripcion, equipo, tipo_persona, orden)
         VALUES ($1, $2, $3, $4, $5, $6, (SELECT coalesce(max(orden) + 1, 0) FROM pipelines WHERE cuenta_id = $2))`;
    const valoresPipeline = [id, cuentaId, datos.nombre, datos.descripcion, datos.equipo, datos.tipoPersona];
    const creadas: { id: string; nombre: string; color: string; provisional: boolean; resultado: ResultadoEtapa | null }[] = [];
    try {
      if (etapas === null) {
        await this.db.query(insertarPipeline, valoresPipeline);
      } else {
        await this.db.transaccion(async cliente => {
          await cliente.query(insertarPipeline, valoresPipeline);
          for (const [orden, etapa] of etapas.entries()) {
            const etapaId = randomUUID();
            await cliente.query(
              `INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, color, provisional, resultado) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [etapaId, id, etapa.nombre, orden, etapa.color, etapa.provisional, etapa.resultado],
            );
            creadas.push({ id: etapaId, ...etapa });
          }
        });
      }
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) {
        // Las etapas ya llegan sin repetir (`validarCrearPipeline`); la base es la última palabra.
        if ((error as { constraint?: string }).constraint === 'pipeline_etapas_nombre_unico') {
          throw new ErrorConflicto('Hay dos etapas con el mismo nombre.', [{ campo: 'etapas', mensaje: 'Repetido.' }]);
        }
        throw new ErrorConflicto('Ya hay un pipeline con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      }
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'pipeline_creado', 'pipeline', id, null, {
      pipelineNombre: datos.nombre,
      equipo: datos.equipo,
      tipoPersona: datos.tipoPersona,
    });
    // Cada etapa con la misma traza que si se hubiera añadido después (`crearEtapa`).
    for (const etapa of creadas) {
      await this.registrar(contexto, cuentaId, 'pipeline_etapa_creada', 'pipeline_etapa', etapa.id, null, {
        pipelineId: id,
        etapaNombre: etapa.nombre,
        color: etapa.color,
        provisional: etapa.provisional,
        resultado: etapa.resultado,
      });
    }
    return this.unPipeline(cuentaId, id);
  }

  async editarPipeline(contexto: Contexto, pipelineIdCrudo: string, cuerpo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipelineId = idValido(pipelineIdCrudo);
    const cambios = validarEditarPipeline(cuerpo);
    const antes = await this.filaPipeline(cuentaId, pipelineId);
    // (032). Un pipeline anterior a la 032 que no la cumpla (la
    // restricción es NOT VALID) solo se puede editar corrigiendo su área.
    exigirRn303(cambios.equipo ?? antes.equipo, antes.tipo_persona);
    // Plan de leads y pipeline (T3): sin el pipeline estándar el
    // motor automático se queda sin pipeline y las conversaciones nuevas no
    // entran. Pasa al ocultarlo y también al mostrar otro de leads con reglas
    // automáticas: con dos, `pipelineEstandar()` no elige ninguno.
    if (cambios.activo === false && (await this.pipelineEstandarDe(cuentaId))?.pipelineId === pipelineId) {
      throw new ErrorConflicto('Este pipeline lo usa el pipeline automático; no se puede ocultar.', [
        { campo: 'activo', mensaje: 'Lo usa el pipeline automático.' },
      ]);
    }
    if (cambios.activo === true && !antes.activo && antes.tipo_persona === 'lead' && (await this.tieneReglasAutomaticas(pipelineId))) {
      const estandar = await this.pipelineEstandarDe(cuentaId);
      if (estandar && estandar.pipelineId !== pipelineId) {
        throw new ErrorConflicto(`El pipeline automático ya usa «${estandar.nombre}». Ocúltalo antes de mostrar este.`, [
          { campo: 'activo', mensaje: 'Ya hay otro con el pipeline automático.' },
        ]);
      }
    }
    const columnas: Record<string, unknown> = {
      nombre: cambios.nombre,
      descripcion: cambios.descripcion,
      equipo: cambios.equipo,
      activo: cambios.activo,
      orden: cambios.orden,
    };
    const asignar = Object.entries(columnas).filter(([, valor]) => valor !== undefined);
    try {
      await this.db.query(
        `UPDATE pipelines SET ${asignar.map(([columna], i) => `${columna} = $${i + 3}`).join(', ')}, actualizado_en = now()
         WHERE id = $1 AND cuenta_id = $2`,
        [pipelineId, cuentaId, ...asignar.map(([, valor]) => valor)],
      );
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay un pipeline con ese nombre.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'pipeline_editado', 'pipeline', pipelineId, {
      pipelineNombre: antes.nombre,
      equipo: antes.equipo,
      activo: antes.activo,
      orden: antes.orden,
    }, {
      pipelineNombre: cambios.nombre,
      descripcion: cambios.descripcion,
      equipo: cambios.equipo,
      activo: cambios.activo,
      orden: cambios.orden,
    });
    return this.unPipeline(cuentaId, pipelineId);
  }

  async crearEtapa(contexto: Contexto, pipelineIdCrudo: string, cuerpo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipelineId = idValido(pipelineIdCrudo);
    const datos = validarCrearEtapa(cuerpo);
    await this.filaPipeline(cuentaId, pipelineId);
    const id = randomUUID();
    try {
      await this.db.transaccion(async cliente => {
        const conteo = await cliente.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pipeline_etapas WHERE pipeline_id = $1`,
          [pipelineId],
        );
        if ((conteo.rows[0]?.n ?? 0) >= LIMITES.ETAPAS_MAX) {
          throw new ErrorValidacion(`Un pipeline tiene como máximo ${LIMITES.ETAPAS_MAX} etapas.`, [{ campo: 'nombre', mensaje: 'Demasiadas etapas.' }]);
        }
        await cliente.query(
          `INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, color, provisional, resultado)
           VALUES ($1, $2, $3, (SELECT coalesce(max(orden) + 1, 0) FROM pipeline_etapas WHERE pipeline_id = $2), $4, $5, $6)`,
          [id, pipelineId, datos.nombre, datos.color, datos.provisional, datos.resultado],
        );
      });
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay una etapa con ese nombre en este pipeline.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'pipeline_etapa_creada', 'pipeline_etapa', id, null, {
      pipelineId,
      etapaNombre: datos.nombre,
      color: datos.color,
      provisional: datos.provisional,
      resultado: datos.resultado,
    });
    return this.unPipeline(cuentaId, pipelineId);
  }

  async editarEtapa(contexto: Contexto, etapaIdCrudo: string, cuerpo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const etapaId = idValido(etapaIdCrudo);
    const cambios = validarEditarEtapa(cuerpo);
    const etapa = await this.filaEtapa(cuentaId, etapaId);
    const columnas: Record<string, unknown> = { nombre: cambios.nombre, color: cambios.color, provisional: cambios.provisional, resultado: cambios.resultado };
    const asignar = Object.entries(columnas).filter(([, valor]) => valor !== undefined);
    try {
      await this.db.query(
        `UPDATE pipeline_etapas SET ${asignar.map(([columna], i) => `${columna} = $${i + 2}`).join(', ')}, actualizado_en = now()
         WHERE id = $1`,
        [etapaId, ...asignar.map(([, valor]) => valor)],
      );
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) throw new ErrorConflicto('Ya hay una etapa con ese nombre en este pipeline.', [{ campo: 'nombre', mensaje: 'Repetido.' }]);
      throw error;
    }
    await this.registrar(contexto, cuentaId, 'pipeline_etapa_editada', 'pipeline_etapa', etapaId,
      { pipelineId: etapa.pipeline_id, etapaNombre: etapa.nombre, color: etapa.color, provisional: etapa.provisional, resultado: etapa.resultado },
      { etapaNombre: cambios.nombre, color: cambios.color, provisional: cambios.provisional, resultado: cambios.resultado },
    );
    return this.unPipeline(cuentaId, etapa.pipeline_id);
  }

  /** Orden nuevo: exactamente las etapas del pipeline, cada una una vez. */
  async ordenarEtapas(contexto: Contexto, pipelineIdCrudo: string, cuerpo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipelineId = idValido(pipelineIdCrudo);
    const orden = validarOrdenEtapas(cuerpo);
    await this.filaPipeline(cuentaId, pipelineId);
    const antes = await this.db.transaccion(async cliente => {
      const actuales = await cliente.query<{ id: string }>(
        `SELECT id FROM pipeline_etapas WHERE pipeline_id = $1 ORDER BY orden FOR UPDATE`,
        [pipelineId],
      );
      const ids = actuales.rows.map(fila => fila.id);
      if (ids.length !== orden.length || ids.some(id => !orden.includes(id))) {
        throw new ErrorValidacion('El orden tiene que llevar todas las etapas del pipeline, cada una una vez.', [
          { campo: 'etapas', mensaje: 'No coincide con las etapas del pipeline.' },
        ]);
      }
      // La restricción de orden único es diferida (029): se comprueba al confirmar.
      for (const [indice, id] of orden.entries()) {
        await cliente.query(`UPDATE pipeline_etapas SET orden = $2, actualizado_en = now() WHERE id = $1`, [id, indice]);
      }
      return ids;
    });
    await this.registrar(contexto, cuentaId, 'pipeline_etapas_ordenadas', 'pipeline', pipelineId, { etapas: antes }, { etapas: orden });
    return this.unPipeline(cuentaId, pipelineId);
  }

  /**
   * Borra una etapa. Si tiene personas, `destino` es obligatorio: pasan a esa
   * etapa del mismo pipeline, con un movimiento `etapa_borrada` cada una. Todo
   * en una transacción: si algo falla, ni se mueve nadie ni se borra la etapa.
   *
   * Una etapa con regla del motor automático (`pipeline_etapa_auto` distinta de
   * `manual` y `manual_sin_salida`) no se borra: 409 antes de tocar nada. Su
   * regla se iría en cascada (057) y, si es la de `general`, el motor y la
   * entrada de leads nuevos se quedarían sin pipeline estándar (plan del
   * T3). Renombrarla sí se puede: la regla va por id.
   */
  async borrarEtapa(contexto: Contexto, etapaIdCrudo: string, destinoCrudo: unknown): Promise<PipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const etapaId = idValido(etapaIdCrudo);
    const etapa = await this.filaEtapa(cuentaId, etapaId);
    const regla = await this.db.query<{ regla: string }>(
      `SELECT regla FROM pipeline_etapa_auto WHERE etapa_id = $1 AND regla NOT IN ('manual', 'manual_sin_salida')`,
      [etapaId],
    );
    if (regla.rows.length > 0) {
      throw new ErrorConflicto('Esta etapa la usa el pipeline automático. Puedes cambiarle el nombre, pero no borrarla.', [
        { campo: 'etapa', mensaje: 'La usa el pipeline automático.' },
      ]);
    }
    const destinoId = destinoCrudo === undefined || destinoCrudo === null || destinoCrudo === ''
      ? null
      : idDeCampo(destinoCrudo, 'destino', 'Etapa destino inválida.');
    let destino: FilaEtapa | null = null;
    if (destinoId !== null) {
      if (destinoId === etapaId) {
        throw new ErrorValidacion('La etapa destino tiene que ser otra.', [{ campo: 'destino', mensaje: 'Es la misma etapa.' }]);
      }
      destino = await this.filaEtapaOpcional(cuentaId, destinoId);
      if (!destino || destino.pipeline_id !== etapa.pipeline_id) {
        throw new ErrorValidacion('La etapa destino tiene que ser del mismo pipeline.', [{ campo: 'destino', mensaje: 'Otra etapa de este pipeline.' }]);
      }
    }

    const movidas = await this.db.transaccion(async cliente => {
      // Bloquear la etapa frena a quien quiera meter a alguien en ella mientras
      // se borra (la clave foránea de la posición la comparte).
      await cliente.query(`SELECT id FROM pipeline_etapas WHERE id = $1 FOR UPDATE`, [etapaId]);
      const enEtapa = await cliente.query<{ id: string }>(
        `SELECT id FROM pipeline_posiciones WHERE etapa_id = $1 FOR UPDATE`,
        [etapaId],
      );
      const personas = enEtapa.rows.length;
      if (personas > 0 && !destino) {
        throw new ErrorValidacion(
          `Esta etapa tiene ${personas} ${personas === 1 ? 'persona' : 'personas'}: elige a qué etapa pasan antes de borrarla.`,
          [{ campo: 'destino', mensaje: 'Obligatorio: la etapa tiene personas.' }],
        );
      }
      if (personas > 0 && destino) {
        await cliente.query(
          `INSERT INTO pipeline_movimientos (id, cuenta_id, pipeline_id, tipo_persona, lead_id, cliente_id,
             etapa_origen_id, etapa_origen_nombre, en_origen_desde, etapa_destino_id, etapa_destino_nombre, origen, movido_por)
           SELECT gen_random_uuid(), p.cuenta_id, p.pipeline_id, p.tipo_persona, p.lead_id, p.cliente_id,
                  $1, $2, p.movido_en, $3, $4, 'etapa_borrada', $5
           FROM pipeline_posiciones p WHERE p.etapa_id = $1`,
          [etapaId, etapa.nombre, destino.id, destino.nombre, contexto.actor.id],
        );
        await cliente.query(
          `UPDATE pipeline_posiciones SET etapa_id = $2, movido_en = now(), movido_por = $3 WHERE etapa_id = $1`,
          [etapaId, destino.id, contexto.actor.id],
        );
      }
      await cliente.query(`DELETE FROM pipeline_etapas WHERE id = $1`, [etapaId]);
      // Sin huecos en el orden (la restricción es diferida).
      await cliente.query(
        `UPDATE pipeline_etapas e SET orden = r.n - 1
         FROM (SELECT id, row_number() OVER (ORDER BY orden) AS n FROM pipeline_etapas WHERE pipeline_id = $1) r
         WHERE e.id = r.id AND e.orden <> r.n - 1`,
        [etapa.pipeline_id],
      );
      return personas;
    });

    await this.registrar(contexto, cuentaId, 'pipeline_etapa_borrada', 'pipeline_etapa', etapaId,
      { pipelineId: etapa.pipeline_id, etapaNombre: etapa.nombre, personas: movidas },
      { destinoId: destino?.id ?? null, personasMovidas: movidas },
    );
    return this.unPipeline(cuentaId, etapa.pipeline_id);
  }

  //****************************************//
  //**** Eliminar un pipeline ****//
  //****************************************//

  /**
   * Lo que pasaría al eliminar el pipeline, para la confirmación del panel: sus etapas, sus personas,
   * si algo lo impide y a qué pipelines pueden pasar sus personas. No cambia nada.
   */
  async eliminacionPipeline(contexto: Contexto, pipelineIdCrudo: string): Promise<EliminacionPipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipeline = await this.filaPipeline(cuentaId, idValido(pipelineIdCrudo));
    const conteo = await this.db.query<{ etapas: number; personas: number }>(
      `SELECT (SELECT count(*)::int FROM pipeline_etapas WHERE pipeline_id = $1) AS etapas,
              (SELECT count(*)::int FROM pipeline_posiciones WHERE pipeline_id = $1) AS personas`,
      [pipeline.id],
    );
    const etapas = conteo.rows[0]?.etapas ?? 0;
    const personas = conteo.rows[0]?.personas ?? 0;
    const destinos = await this.destinosAlEliminar(cuentaId, pipeline);
    const bloqueo = (await this.bloqueoEliminar(this.db, pipeline.id)) ?? (personas > 0 && destinos.length === 0 ? sinDestino(pipeline) : null);
    return { pipelineId: pipeline.id, nombre: pipeline.nombre, tipoPersona: pipeline.tipo_persona, etapas, personas, bloqueo, destinos };
  }

  /**
   * Elimina un pipeline. `pipeline:administrar`.
   *
   * - `confirmacion`: el nombre del pipeline, escrito por quien elimina (sin importar mayúsculas ni espacios
   *   de los extremos). Sin él, 422: nada se borra por un clic o una llamada suelta.
   * - No se elimina (409, antes de tocar nada) el que tiene reglas del pipeline automático
   *   (`pipeline_etapa_auto` distinta de `manual*`): es el estandarizado del que dependen el motor y el alta
   *   desde Chatwoot (`pipeline-estandar.ts`). Tampoco el que tiene activa una acción de etapa que pone
   *   `cita-agendada` (dispara el envío a Meta): se desactiva antes.
   * - Con personas, `destino` es obligatorio: una etapa de OTRO pipeline activo del mismo tipo de persona.
   *   Pasan allí con un movimiento cada una en `pipeline_movimientos` (en el pipeline destino, para que la
   *   historia sobreviva: `tipo = 'cambio_de_pipeline'`, `pipeline_origen_*` del eliminado, origen
   *   `etapa_borrada`, como al borrar una etapa) y quedan fijadas a mano. Sin otro pipeline al que pasarlas, 409.
   * - Lo demás se va por las claves foráneas de las migraciones (ON DELETE CASCADE, sin tocarlas): etapas,
   *   acciones de etapa y sus pendientes, reglas automáticas `manual*`, accesos de equipo, reglas de
   *   etiqueta que movían a sus etapas, exclusiones de campañas por etapa y el historial de movimientos
   *   DENTRO del pipeline. Los conteos quedan en la auditoría `pipeline_eliminado`.
   *
   * Todo en una transacción con el pipeline bloqueado (nadie mete a una persona mientras tanto): si algo
   * falla, no se mueve nadie ni se borra nada.
   */
  async eliminarPipeline(contexto: Contexto, pipelineIdCrudo: string, confirmacionCruda: unknown, destinoCrudo: unknown): Promise<PipelineEliminadoVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipeline = await this.filaPipeline(cuentaId, idValido(pipelineIdCrudo));
    const bloqueo = await this.bloqueoEliminar(this.db, pipeline.id);
    if (bloqueo) throw new ErrorConflicto(bloqueo.mensaje, [{ campo: 'pipeline', mensaje: bloqueo.mensaje }]);
    if (typeof confirmacionCruda !== 'string' || normalizarNombre(confirmacionCruda) !== normalizarNombre(pipeline.nombre)) {
      throw new ErrorValidacion('Escribe el nombre del pipeline para confirmar que quieres eliminarlo.', [
        { campo: 'confirmacion', mensaje: 'No coincide con el nombre del pipeline.' },
      ]);
    }
    const destinoId = destinoCrudo === undefined || destinoCrudo === null || destinoCrudo === ''
      ? null
      : idDeCampo(destinoCrudo, 'destino', 'Etapa destino inválida.');
    // Fuera de la transacción: dentro solo se usa su cliente (con PGlite, otra consulta esperaría a que termine).
    const destinos = await this.destinosAlEliminar(cuentaId, pipeline);
    let destino: { etapa: FilaEtapa; pipeline: PipelineVista } | null = null;
    if (destinoId !== null) {
      const etapa = await this.filaEtapaOpcional(cuentaId, destinoId);
      const suPipeline = etapa ? destinos.find(p => p.id === etapa.pipeline_id) : undefined;
      if (!etapa || !suPipeline) {
        throw new ErrorValidacion('Las personas tienen que pasar a una etapa de otro pipeline activo del mismo tipo.', [
          { campo: 'destino', mensaje: 'Elige una etapa de otro pipeline activo.' },
        ]);
      }
      destino = { etapa, pipeline: suPipeline };
    }

    const resultado = await this.db.transaccion(async cliente => {
      // Bloquear el pipeline frena a quien quiera meter a alguien en él mientras se elimina (la clave foránea
      // de la posición lo comparte); bloquear la etapa destino, a quien quiera borrarla a la vez.
      await cliente.query(`SELECT id FROM pipelines WHERE id = $1 AND cuenta_id = $2 FOR UPDATE`, [pipeline.id, cuentaId]);
      // Otra vez dentro: una regla automática o una acción hacia Meta puestas entre la lectura y ahora.
      const otraVez = await this.bloqueoEliminar(cliente, pipeline.id);
      if (otraVez) throw new ErrorConflicto(otraVez.mensaje, [{ campo: 'pipeline', mensaje: otraVez.mensaje }]);
      if (destino) {
        const sigue = await cliente.query(
          `SELECT 1 FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
           WHERE e.id = $1 AND p.activo AND p.cuenta_id = $2 FOR SHARE OF e`,
          [destino.etapa.id, cuentaId],
        );
        if (sigue.rows.length === 0) throw new ErrorConflicto('La etapa destino ya no está disponible. Recarga y elige otra.');
      }
      const enPipeline = await cliente.query<{ id: string }>(`SELECT id FROM pipeline_posiciones WHERE pipeline_id = $1 FOR UPDATE`, [pipeline.id]);
      const personas = enPipeline.rows.length;
      if (personas > 0 && !destino) {
        if (destinos.length === 0) throw new ErrorConflicto(sinDestino(pipeline).mensaje, [{ campo: 'destino', mensaje: 'No hay otro pipeline al que pasarlas.' }]);
        throw new ErrorValidacion(
          `Este pipeline tiene ${personas} ${personas === 1 ? 'persona' : 'personas'}: elige a qué pipeline y etapa pasan antes de eliminarlo.`,
          [{ campo: 'destino', mensaje: 'Obligatorio: el pipeline tiene personas.' }],
        );
      }
      if (personas > 0 && destino) {
        await cliente.query(
          `INSERT INTO pipeline_movimientos (id, cuenta_id, pipeline_id, tipo_persona, lead_id, cliente_id,
             etapa_origen_id, etapa_origen_nombre, en_origen_desde, etapa_destino_id, etapa_destino_nombre, origen, movido_por,
             tipo, pipeline_origen_id, pipeline_origen_nombre)
           SELECT gen_random_uuid(), p.cuenta_id, $2, p.tipo_persona, p.lead_id, p.cliente_id,
                  p.etapa_id, e.nombre, p.movido_en, $3, $4, 'etapa_borrada', $5,
                  'cambio_de_pipeline', $1, $6
           FROM pipeline_posiciones p JOIN pipeline_etapas e ON e.id = p.etapa_id
           WHERE p.pipeline_id = $1`,
          [pipeline.id, destino.pipeline.id, destino.etapa.id, destino.etapa.nombre, contexto.actor.id, pipeline.nombre],
        );
        await cliente.query(
          `UPDATE pipeline_posiciones SET pipeline_id = $2, etapa_id = $3, movido_en = now(), movido_por = $4, fijada_a_mano = true
           WHERE pipeline_id = $1`,
          [pipeline.id, destino.pipeline.id, destino.etapa.id, contexto.actor.id],
        );
      }
      // Lo que se va en cascada, para la auditoría.
      const conteos = await cliente.query<Record<string, number>>(
        `SELECT (SELECT count(*)::int FROM pipeline_etapas WHERE pipeline_id = $1) AS etapas,
                (SELECT count(*)::int FROM pipeline_etapa_acciones WHERE pipeline_id = $1) AS "accionesEtapa",
                (SELECT count(*)::int FROM pipeline_acciones_pendientes WHERE pipeline_id = $1 AND estado = 'pendiente') AS "accionesPendientes",
                (SELECT count(*)::int FROM pipeline_etapa_auto WHERE pipeline_id = $1) AS "etapasAutomaticas",
                (SELECT count(*)::int FROM pipeline_acceso_equipos WHERE pipeline_id = $1) AS "accesosEquipo",
                (SELECT count(*)::int FROM etiqueta_reglas WHERE pipeline_id = $1) AS "reglasEtiqueta",
                (SELECT count(*)::int FROM pipeline_movimientos WHERE pipeline_id = $1) AS "movimientosHistorial"`,
        [pipeline.id],
      );
      await cliente.query(`DELETE FROM pipelines WHERE id = $1 AND cuenta_id = $2`, [pipeline.id, cuentaId]);
      return { personas, conteos: conteos.rows[0] ?? {} };
    });

    const salidaDestino = destino && resultado.personas > 0
      ? { pipelineId: destino.pipeline.id, pipelineNombre: destino.pipeline.nombre, etapaId: destino.etapa.id, etapaNombre: destino.etapa.nombre }
      : null;
    await this.registrar(contexto, cuentaId, 'pipeline_eliminado', 'pipeline', pipeline.id, {
      pipelineNombre: pipeline.nombre,
      equipo: pipeline.equipo,
      tipoPersona: pipeline.tipo_persona,
      activo: pipeline.activo,
      personas: resultado.personas,
      ...resultado.conteos,
    }, {
      personasMovidas: resultado.personas,
      destinoPipelineId: salidaDestino?.pipelineId ?? null,
      destinoPipelineNombre: salidaDestino?.pipelineNombre ?? null,
      destinoEtapaId: salidaDestino?.etapaId ?? null,
      destinoEtapaNombre: salidaDestino?.etapaNombre ?? null,
    });
    return {
      pipelineId: pipeline.id,
      nombre: pipeline.nombre,
      etapas: Number(resultado.conteos['etapas'] ?? 0),
      personasMovidas: resultado.personas,
      destino: salidaDestino,
    };
  }

  /** Otros pipelines activos del mismo tipo de persona, con al menos una etapa: a ellos pueden pasar sus personas. */
  private async destinosAlEliminar(cuentaId: string, pipeline: FilaPipeline): Promise<PipelineVista[]> {
    const filas = await this.db.query<FilaPipeline>(
      `SELECT p.id, p.nombre, p.descripcion, p.equipo, p.tipo_persona, p.activo, p.orden FROM pipelines p
       WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = $2 AND p.id <> $3
         AND EXISTS (SELECT 1 FROM pipeline_etapas e WHERE e.pipeline_id = p.id)
       ORDER BY p.orden, lower(p.nombre)`,
      [cuentaId, pipeline.tipo_persona, pipeline.id],
    );
    return this.conEtapas(filas.rows);
  }

  /**
   * Lo que impide eliminarlo sin importar sus personas: reglas del pipeline automático (el estandarizado de
   * `pipeline-estandar.ts` las tiene por definición: su etapa `general`) o una acción activa hacia Meta.
   */
  private async bloqueoEliminar(
    q: Consultable,
    pipelineId: string,
  ): Promise<{ motivo: BloqueoEliminarPipeline; mensaje: string } | null> {
    const r = await q.query<{ automatico: boolean; meta: number }>(
      `SELECT EXISTS (SELECT 1 FROM pipeline_etapa_auto WHERE pipeline_id = $1 AND regla NOT IN ('manual', 'manual_sin_salida')) AS automatico,
              (SELECT count(*)::int FROM pipeline_etapa_acciones
               WHERE pipeline_id = $1 AND activa AND ((tipo = 'etiqueta_chatwoot' AND etiqueta = $2) OR tipo = 'meta_pagina')) AS meta`,
      [pipelineId, ETIQUETA_CITA_AGENDADA],
    );
    const fila = r.rows[0];
    if (fila?.automatico) {
      return {
        motivo: 'pipeline_automatico',
        mensaje: 'Este pipeline lo usan el pipeline automático y la entrada de las conversaciones nuevas desde Chatwoot: no se puede eliminar.',
      };
    }
    const meta = Number(fila?.meta ?? 0);
    if (meta > 0) {
      return {
        motivo: 'acciones_meta',
        mensaje: `Este pipeline tiene ${meta === 1 ? 'una acción activa' : `${meta} acciones activas`} que ${meta === 1 ? 'pone' : 'ponen'} «${ETIQUETA_CITA_AGENDADA}» y ${meta === 1 ? 'envía' : 'envían'} la cita a Meta. Desactívala${meta === 1 ? '' : 's'} antes de eliminarlo.`,
      };
    }
    return null;
  }

  //*******************//
  //****  Tablero  ****//
  //*******************//

  /**
   * Columnas con las personas de cada etapa: las que llevan más tiempo en la
   * etapa primero, hasta `limite` por columna, con el total de la columna.
   */
  async tablero(contexto: Contexto, pipelineIdCrudo: string, limiteCrudo: unknown, lineaCruda?: unknown): Promise<TableroPipeline> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const pipelineId = idValido(pipelineIdCrudo);
    const limite = limiteTablero(limiteCrudo);
    const linea = lineaDeConsulta(lineaCruda);
    const [pipeline] = await this.conEtapas([await this.filaPipeline(cuentaId, pipelineId)]);
    if (!pipeline) throw new ErrorNoEncontrado();
    await this.exigirVisible(contexto, pipeline.id);
    await this.exigirVerPersonas(contexto, pipeline.tipoPersona);
    const verTemperatura = pipeline.tipoPersona === 'lead' && (await this.puede(contexto, 'lead:leer'));
    return this.armarTablero(cuentaId, pipeline, limite, verTemperatura, linea, await this.alcancePersonas(contexto, pipeline.tipoPersona));
  }

  /**
   * Las columnas de un pipeline ya visible para quien mira.:
   * cada tarjeta con sus líneas de WhatsApp y, con `linea`, solo quien escribió por esa línea (los totales también): el
   * filtro va en la base, así una línea con pocas personas no queda escondida detrás de las 20 más antiguas de cada
   * columna.
   */
  private async armarTablero(
    cuentaId: string,
    pipeline: PipelineVista,
    limite: number,
    verTemperatura: boolean,
    linea: number | null = null,
    alcance: AlcancePersonas = TODAS_LAS_PERSONAS,
  ): Promise<TableroPipeline> {
    const etapaIds = pipeline.etapas.map(e => e.id);
    const filtro = this.filtroDeLinea(linea);
    const [totales, filas] = await Promise.all([
      this.totalesPorEtapa(cuentaId, pipeline.id, filtro, alcance),
      this.tarjetasDeEtapas(cuentaId, pipeline.id, etapaIds, limite, 0, filtro, alcance),
    ]);
    const ahora = Date.now();
    const indice = this.indiceLineas();
    const columnas = pipeline.etapas.map(etapa => ({
      etapa,
      total: totales.get(etapa.id) ?? 0,
      personas: filas.filter(fila => fila.etapa_id === etapa.id).map(fila => this.tarjeta(fila, verTemperatura, ahora, indice)),
    }));
    const lineas = this.lineasOfrecidas();
    return { pipeline, limitePorColumna: limite, columnas, ...(lineas ? { lineas, linea } : {}) };
  }

  /** Las líneas que lee el CRM, para el filtro; `undefined` sin lectura de Chatwoot. */
  private lineasOfrecidas() {
    const estado = this.sincronizador?.estado();
    return estado?.configurado ? lineasDelCrm(estado.bandejas) : undefined;
  }

  /** Quién escribió por `linea` (de la foto del sincronizador); sin lectura, nadie. `null`: sin filtro. */
  private filtroDeLinea(linea: number | null): FiltroLinea | null {
    if (linea === null) return null;
    return this.sincronizador ? personasDeLinea(this.sincronizador.todas(), linea) : { hashes: [], fichas: [] };
  }

  /** El índice de conversaciones para las líneas de las tarjetas (una pasada por la foto, por petición). */
  private indiceLineas(): IndiceConversaciones | null {
    return this.sincronizador ? indiceDeConversaciones(this.sincronizador.todas()) : null;
  }

  /**
   * «Ver más» de una columna del tablero del panel: las personas de la etapa desde la n.º `desde` (en el orden
   * del tablero), hasta `limite`. Mismos permisos que {@link tablero}.
   */
  async columnaTablero(
    contexto: Contexto,
    pipelineIdCrudo: string,
    etapaIdCruda: string,
    desdeCrudo: unknown,
    limiteCrudo: unknown,
    lineaCruda?: unknown,
  ): Promise<PaginaColumnaTablero> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const pipelineId = idValido(pipelineIdCrudo);
    const etapaId = idValido(etapaIdCruda);
    const limite = limiteTablero(limiteCrudo);
    const linea = lineaDeConsulta(lineaCruda);
    const desde = desdeCrudo === undefined || desdeCrudo === '' ? 0 : Number(desdeCrudo);
    if (!Number.isInteger(desde) || desde < 0 || desde > 1_000_000) {
      throw new ErrorValidacion('Desde inválido.', [{ campo: 'desde', mensaje: 'Entero desde 0.' }]);
    }
    const [pipeline] = await this.conEtapas([await this.filaPipeline(cuentaId, pipelineId)]);
    if (!pipeline || !pipeline.etapas.some(e => e.id === etapaId)) throw new ErrorNoEncontrado();
    await this.exigirVisible(contexto, pipeline.id);
    await this.exigirVerPersonas(contexto, pipeline.tipoPersona);
    const verTemperatura = pipeline.tipoPersona === 'lead' && (await this.puede(contexto, 'lead:leer'));
    const filtro = this.filtroDeLinea(linea);
    const alcance = await this.alcancePersonas(contexto, pipeline.tipoPersona);
    const [totales, filas] = await Promise.all([
      this.totalesPorEtapa(cuentaId, pipeline.id, filtro, alcance),
      this.tarjetasDeEtapas(cuentaId, pipeline.id, [etapaId], limite, desde, filtro, alcance),
    ]);
    const ahora = Date.now();
    const indice = this.indiceLineas();
    return { etapaId, total: totales.get(etapaId) ?? 0, desde, personas: filas.map(fila => this.tarjeta(fila, verTemperatura, ahora, indice)) };
  }

  /**
   * Personas por etapa (un `count` agrupado sobre el índice del tablero); con `filtro`, solo las de esa línea; con
   * ámbito «propios», solo las suyas (`alcance`).
   */
  private async totalesPorEtapa(
    cuentaId: string,
    pipelineId: string,
    filtro: FiltroLinea | null = null,
    alcance: AlcancePersonas = TODAS_LAS_PERSONAS,
  ): Promise<Map<string, number>> {
    const filas =
      filtro || alcance.ambito === 'propios'
        ? await this.db.query<{ etapa_id: string; n: number | string }>(
            `SELECT pos.etapa_id, count(*) AS n
             FROM pipeline_posiciones pos
             LEFT JOIN leads l ON l.id = pos.lead_id AND l.cuenta_id = pos.cuenta_id
             LEFT JOIN clientes pa ON pa.id = pos.cliente_id AND pa.cuenta_id = pos.cuenta_id
             WHERE pos.pipeline_id = $1 AND pos.cuenta_id = $2 AND ($5::boolean OR ${sqlDeLaLinea('$3', '$4')})
               AND ${sqlPersonaVisible(alcance, '$2', '$6::uuid')}
             GROUP BY pos.etapa_id`,
            [pipelineId, cuentaId, filtro?.hashes ?? [], filtro?.fichas ?? [], filtro === null, alcance.usuarioId],
          )
        : await this.db.query<{ etapa_id: string; n: number | string }>(
            `SELECT etapa_id, count(*) AS n FROM pipeline_posiciones WHERE pipeline_id = $1 AND cuenta_id = $2 GROUP BY etapa_id`,
            [pipelineId, cuentaId],
          );
    return new Map(filas.rows.map(f => [f.etapa_id, Number(f.n)]));
  }

  /**
   * Las tarjetas de cada etapa, las que llevan más tiempo primero, de la n.º `desde` hasta `limite`.: una
   * subconsulta con `LIMIT` por etapa (`LATERAL`, por el índice `pipeline_posiciones_tablero`) y no una ventana sobre
   * todas las posiciones del pipeline: con 12.000 leads en él, el tablero numeraba las 12.000 para dar 600.
   */
  private async tarjetasDeEtapas(
    cuentaId: string,
    pipelineId: string,
    etapaIds: readonly string[],
    limite: number,
    desde: number,
    filtro: FiltroLinea | null = null,
    alcance: AlcancePersonas = TODAS_LAS_PERSONAS,
  ): Promise<FilaTarjeta[]> {
    if (etapaIds.length === 0) return [];
    const filas = await this.db.query<FilaTarjeta>(
      `SELECT t.*
       FROM unnest($3::uuid[]) WITH ORDINALITY AS e(id, orden)
       CROSS JOIN LATERAL (
         SELECT pos.etapa_id, pos.lead_id, pos.cliente_id, pos.movido_en,
                l.nombre_cifrado AS nombre_lead,
                pa.nombres_cifrado AS nombres_cliente, pa.primer_apellido_cifrado AS apellido_cliente,
                s.nivel,
                pos.fijada_a_mano,
                pos.id AS posicion_id,
                l.telefono_hash AS hash_lead, pa.telefono_hash AS hash_cliente
         FROM pipeline_posiciones pos
         LEFT JOIN leads l ON l.id = pos.lead_id AND l.cuenta_id = pos.cuenta_id
         LEFT JOIN clientes pa ON pa.id = pos.cliente_id AND pa.cuenta_id = pos.cuenta_id
         LEFT JOIN lead_scores s ON s.lead_id = pos.lead_id AND s.cuenta_id = pos.cuenta_id
         WHERE pos.pipeline_id = $1 AND pos.cuenta_id = $2 AND pos.etapa_id = e.id
           AND ($8::boolean OR ${sqlDeLaLinea('$6', '$7')})
           AND ${sqlPersonaVisible(alcance, '$2', '$9::uuid')}
         ORDER BY pos.movido_en, pos.id
         LIMIT $4 OFFSET $5
       ) t
       ORDER BY e.orden, t.movido_en, t.posicion_id`,
      [pipelineId, cuentaId, etapaIds, limite, desde, filtro?.hashes ?? [], filtro?.fichas ?? [], filtro === null, alcance.usuarioId],
    );
    return filas.rows;
  }

  /** Mover desde el tablero del panel. La persona va en el cuerpo: es de la cuenta o no existe. */
  async mover(contexto: Contexto, pipelineIdCrudo: string, cuerpo: unknown): Promise<ResultadoMovimiento> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const pipelineId = idValido(pipelineIdCrudo);
    const c = cuerpoObjeto(cuerpo);
    const crudo = c['persona'];
    if (typeof crudo !== 'object' || crudo === null) {
      throw new ErrorValidacion('Falta la persona.', [{ campo: 'persona', mensaje: 'Obligatorio.' }]);
    }
    const persona: PersonaPipeline = {
      tipo: tipoPersona((crudo as Record<string, unknown>)['tipo'], 'persona.tipo'),
      id: idValido((crudo as Record<string, unknown>)['id']),
    };
    const etapaId = idDeCampo(c['etapaId'], 'etapaId', 'Elige la etapa.');
    const pipeline = await this.filaPipeline(cuentaId, pipelineId);
    await this.exigirVisible(contexto, pipeline.id);
    await exigirVisibleCrm(this.db, contexto, cuentaId, persona.tipo, persona.id);
    return this.moverPersona(contexto, cuentaId, pipeline, persona, etapaId, desdeEtapa(c), 'panel', null);
  }

  //********************************************//
  //**** Dashboard App de Chatwoot ****//
  //********************************************//

  /**
   * Dónde está la persona de la conversación (el único pipeline, o ninguno) y
   * a qué pipelines activos de su tipo se la puede llevar (v-07).
   */
  async chatwoot(contexto: Contexto, conversacionCruda: unknown): Promise<PipelineChatwootVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const { conversacionId, persona } = await this.personas.resolver(cuentaId, conversacionCruda);
    if (!persona) {
      await this.registrar(contexto, cuentaId, 'pipeline_chatwoot_leido', 'conversacion_chatwoot', null, null, {
        chatwootConversacionId: conversacionId,
        encontrada: false,
      });
      return { conversacionId, persona: null, actual: null, pipelines: [], puedeMover: true };
    }
    await this.exigirVerPersonas(contexto, persona.tipo);
    await exigirVisibleCrm(this.db, contexto, cuentaId, persona.tipo, persona.id);
    const { actual, pipelines: vistas, deOtroEquipo } = await this.ubicacion(contexto, cuentaId, persona);
    await this.registrar(contexto, cuentaId, 'pipeline_chatwoot_leido', persona.tipo, persona.id, null, {
      chatwootConversacionId: conversacionId,
      encontrada: true,
    });
    return {
      conversacionId,
      persona: { tipo: persona.tipo, nombre: await this.nombreDe(cuentaId, persona), rutaCrm: rutaCrm(persona) },
      actual,
      pipelines: vistas,
      // Mover es del mismo módulo que ver (080): quien llega aquí puede, salvo con una persona de otro equipo.
      puedeMover: !deOtroEquipo,
      ...(deOtroEquipo ? { pipelineDeOtroEquipo: true as const } : {}),
    };
  }

  /**
   * dónde está una persona y a qué pipelines se la puede llevar, desde su ficha del panel (la misma regla que la
   * Dashboard App de Chatwoot: destinos activos de su tipo visibles por equipo; uno de otro equipo no se dice).
   * `pipeline:leer` y el módulo de la persona. Mover sigue siendo `POST pipelines/:id/mover`.
   */
  async persona(contexto: Contexto, tipoCrudo: unknown, idCrudo: unknown): Promise<UbicacionPersonaPipelineVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const persona: PersonaPipeline = { tipo: tipoPersona(tipoCrudo, 'tipo'), id: idValido(idCrudo) };
    await this.exigirVerPersonas(contexto, persona.tipo);
    await exigirVisibleCrm(this.db, contexto, cuentaId, persona.tipo, persona.id);
    const { actual, pipelines, deOtroEquipo } = await this.ubicacion(contexto, cuentaId, persona);
    return { actual, pipelines, pipelineDeOtroEquipo: deOtroEquipo };
  }

  /** Destinos (activos de su tipo, visibles por equipo) y posición actual; una de otro equipo no se dice. */
  private async ubicacion(
    contexto: Contexto,
    cuentaId: string,
    persona: PersonaPipeline,
  ): Promise<{ actual: PosicionActual | null; pipelines: PipelineVista[]; deOtroEquipo: boolean }> {
    const todos = await this.puede(contexto, PERMISO_PIPELINE.administrar);
    const pipelines = await this.db.query<FilaPipeline>(
      `SELECT p.id, p.nombre, p.descripcion, p.equipo, p.tipo_persona, p.activo, p.orden FROM pipelines p
       WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = $2 ${todos ? '' : `AND ${visibleSql('p', '$3')}`}
       ORDER BY p.orden, lower(p.nombre)`,
      todos ? [cuentaId, persona.tipo] : [cuentaId, persona.tipo, contexto.actor.id],
    );
    const vistas = await this.conEtapas(pipelines.rows);
    let actual = await this.posicionActual(cuentaId, persona, vistas);
    const deOtroEquipo = actual !== null && !todos && !(await pipelineVisible(this.db, actual.pipeline.id, contexto.actor.id));
    if (deOtroEquipo) actual = null;
    return { actual, pipelines: vistas, deOtroEquipo };
  }

  /**
   * Mover desde Chatwoot. Del cuerpo solo se leen la conversación, el pipeline,
   * la etapa y la etapa que se veía: la persona la resuelve el servidor. Un id
   * de persona en el cuerpo se ignora, lo mande quien lo mande.
   */
  async moverDesdeChatwoot(contexto: Contexto, cuerpo: unknown): Promise<ResultadoMovimiento> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const c = cuerpoObjeto(cuerpo);
    const conversacion = validarConversacionId(c['conversacion']);
    const pipelineId = idDeCampo(c['pipelineId'], 'pipelineId', 'Elige el pipeline.');
    const etapaId = idDeCampo(c['etapaId'], 'etapaId', 'Elige la etapa.');
    const desde = desdeEtapa(c);
    const pipeline = await this.filaPipeline(cuentaId, pipelineId);
    await this.exigirVisible(contexto, pipeline.id);
    const { persona } = await this.personas.resolver(cuentaId, conversacion);
    if (!persona) throw new ErrorNoEncontrado('El contacto de esta conversación no tiene ficha en el CRM.');
    await exigirVisibleCrm(this.db, contexto, cuentaId, persona.tipo, persona.id);
    return this.moverPersona(contexto, cuentaId, pipeline, persona, etapaId, desde, 'chatwoot', conversacion);
  }

  //**********************************************************//
  //**** «Pipeline» en el menú de Chatwoot ****//
  //**********************************************************//

  /*
   * Lo llama `modulos/pipeline-chatwoot/` DESPUÉS de comprobar la sesión de
   * Chatwoot contra Chatwoot y de leer allí el rol y los equipos de quien mira
   * (`MiradaChatwoot`). La cuenta del CRM la decide el servidor. Las reglas de
   * mover son las del panel (`moverNucleo`): pipeline activo, tipo de persona,
   * etapa del pipeline, una persona en un solo pipeline (v-07), no sacar a
   * nadie de un pipeline que no se ve, choque con otro movimiento (409),
   * historial y auditoría. Solo cambia la regla de visibilidad
   * (`visibleChatwootSql`) y que el actor es un usuario de Chatwoot.
   */

  /** Los pipelines que ve quien está en Chatwoot: un administrador, todos (como en el panel); un agente, los activos de sus áreas. */
  async listarDesdeChatwoot(cuentaId: string, mirada: MiradaChatwoot): Promise<PipelineVista[]> {
    if (!mirada.administrador && mirada.areas.length === 0) return [];
    const pipelines = await this.db.query<FilaPipeline>(
      `SELECT p.id, p.nombre, p.descripcion, p.equipo, p.tipo_persona, p.activo, p.orden FROM pipelines p
       WHERE p.cuenta_id = $1 ${mirada.administrador ? '' : `AND p.activo AND ${visibleChatwootSql('p', '$2')}`}
       ORDER BY p.orden, lower(p.nombre)`,
      mirada.administrador ? [cuentaId] : [cuentaId, [...mirada.areas]],
    );
    return this.conEtapas(pipelines.rows);
  }

  /** El tablero de un pipeline que quien está en Chatwoot ve (si no, 404). Con la temperatura de los leads. Deja auditoría de la lectura. */
  async tableroDesdeChatwoot(cuentaId: string, pipelineIdCrudo: string, mirada: MiradaChatwoot, limiteCrudo?: unknown): Promise<TableroPipeline> {
    const pipelineId = idValido(pipelineIdCrudo);
    const limite = limiteTablero(limiteCrudo);
    const fila = await this.filaPipeline(cuentaId, pipelineId);
    await this.exigirVisibleChatwoot(mirada, fila.id);
    const [pipeline] = await this.conEtapas([fila]);
    if (!pipeline) throw new ErrorNoEncontrado();
    const tablero = await this.armarTablero(cuentaId, pipeline, limite, pipeline.tipoPersona === 'lead');
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'pipeline_chatwoot_menu_leido',
      recurso: 'pipeline',
      recursoId: pipeline.id,
      solicitudId: randomUUID(),
      antes: null,
      despues: { chatwootUsuarioId: mirada.usuarioId, chatwootAdministrador: mirada.administrador, personas: tablero.columnas.reduce((n, c) => n + c.total, 0) },
    });
    return tablero;
  }

  /**
   * Mover desde el menú de Chatwoot. La persona va en el cuerpo, como en el
   * panel: es de la cuenta o no existe (lo comprueba `moverNucleo`). La
   * conversación, para las acciones de etapa, la da el servidor
   * (`conversacionDe`), nunca el navegador.
   */
  async moverDesdeChatwootMenu(
    cuentaId: string,
    pipelineIdCrudo: string,
    cuerpo: unknown,
    mirada: MiradaChatwoot,
    conversacionDe: (persona: PersonaPipeline) => Promise<number | null> = async () => null,
  ): Promise<ResultadoMovimiento> {
    const pipelineId = idValido(pipelineIdCrudo);
    const c = cuerpoObjeto(cuerpo);
    const crudo = c['persona'];
    if (typeof crudo !== 'object' || crudo === null) {
      throw new ErrorValidacion('Falta la persona.', [{ campo: 'persona', mensaje: 'Obligatorio.' }]);
    }
    const persona: PersonaPipeline = {
      tipo: tipoPersona((crudo as Record<string, unknown>)['tipo'], 'persona.tipo'),
      id: idValido((crudo as Record<string, unknown>)['id']),
    };
    const etapaId = idDeCampo(c['etapaId'], 'etapaId', 'Elige la etapa.');
    const pipeline = await this.filaPipeline(cuentaId, pipelineId);
    await this.exigirVisibleChatwoot(mirada, pipeline.id);
    const conversacionId = await conversacionDe(persona);
    return this.moverNucleo({ tipo: 'chatwoot', mirada }, cuentaId, pipeline, persona, etapaId, desdeEtapa(c), 'chatwoot', conversacionId);
  }

  /**
   * Ficha del panel «Contacto» de Chatwoot ( del
   * «Etapa y temperatura»): la asesora cambia la etapa de la
   * persona de ESA conversación. Las reglas de `moverNucleo` (las del panel y
   * del menú de Chatwoot: pipeline activo, lead sin convertir, etapa del
   * pipeline, una persona en un solo pipeline, no sacar a nadie de un pipeline
   * que no ve, choque con otro movimiento → 409), historial y auditoría con su
   * id de Chatwoot y `vista: 'ficha_chatwoot'`. La posición queda fijada a mano
   * (el motor solo la mueve con un avance claro). La persona y la conversación
   * las pone el servidor (la conversación que Chatwoot le deja ver y su
   * teléfono verificado: `CasosFichaContacto`), nunca el navegador.
   */
  async moverDesdeFicha(datos: {
    cuentaId: string;
    pipelineId: string;
    etapaId: string;
    leadId: string;
    /** La etapa en la que la asesora la vio (`null`: sin etapa). Si cambió mientras tanto, 409. */
    desdeEtapaId: string | null;
    mirada: MiradaChatwoot;
    conversacionId: number;
  }): Promise<ResultadoMovimiento> {
    const pipeline = await this.filaPipeline(datos.cuentaId, datos.pipelineId);
    return this.moverNucleo(
      { tipo: 'chatwoot', mirada: datos.mirada, vista: 'ficha_chatwoot' },
      datos.cuentaId,
      pipeline,
      { tipo: 'lead', id: datos.leadId },
      datos.etapaId,
      { comprobar: true, etapaId: datos.desdeEtapaId },
      'chatwoot',
      datos.conversacionId,
    );
  }

  //*****************************//
  //****  Mover: una regla  ****//
  //*****************************//

  private moverPersona(
    contexto: Contexto,
    cuentaId: string,
    pipeline: FilaPipeline,
    persona: PersonaPipeline,
    etapaId: string,
    desde: { comprobar: boolean; etapaId: string | null },
    origen: Origen,
    conversacionId: number | null,
  ): Promise<ResultadoMovimiento> {
    return this.moverNucleo({ tipo: 'persona', contexto }, cuentaId, pipeline, persona, etapaId, desde, origen, conversacionId);
  }

  /**
   * Mover por una regla de etiqueta: lo llama el ejecutor de
   * acciones, sin sesión de nadie. Las mismas reglas que un movimiento a mano
   * (una persona en un solo pipeline, v-07/030: si está en otro, se traslada)
   * y la visibilidad por equipo con los equipos del pipeline
   * destino en lugar de una persona (`visibleParaEquiposDeSql`): una regla no
   * saca a nadie de un pipeline de otro equipo. Queda como movido desde
   * Chatwoot, sin `movido_por`, y la auditoría dice qué regla y qué etiqueta.
   *
   * Lo que no se puede hacer (pipeline desactivado, tipo de persona distinto,
   * etapa que ya no es del pipeline, pipeline de otro equipo) lanza
   * `ErrorValidacion`, `ErrorNoEncontrado` o `ErrorProhibido`; un choque con
   * otro movimiento a la vez, `ErrorConflicto`.
   */
  async moverPorRegla(datos: {
    cuentaId: string;
    pipelineId: string;
    etapaId: string;
    persona: PersonaPipeline;
    conversacionId: number;
    reglaId: string;
    etiqueta: string;
    cadena: readonly string[];
  }): Promise<ResultadoMovimiento> {
    const pipeline = await this.filaPipeline(datos.cuentaId, datos.pipelineId);
    return this.moverNucleo(
      { tipo: 'regla', reglaId: datos.reglaId, etiqueta: datos.etiqueta, cadena: datos.cadena },
      datos.cuentaId,
      pipeline,
      datos.persona,
      datos.etapaId,
      { comprobar: false, etapaId: null },
      'chatwoot',
      datos.conversacionId,
    );
  }

  /**
   * mover por un disparador (por mensaje o por condición), sin sesión de nadie. Las mismas reglas que una regla
   * de etiqueta (`moverPorRegla`): una persona en un solo pipeline, no se saca a nadie de un pipeline de otro equipo y
   * se encolan las acciones de la etapa destino. La posición queda fijada (el motor automático no la deshace) y la
   * auditoría dice qué disparador. No suelta la temperatura puesta a mano: eso lo hace una persona al mover.
   */
  async moverPorDisparador(datos: {
    cuentaId: string;
    pipelineId: string;
    etapaId: string;
    persona: PersonaPipeline;
    /** `null`: el disparador mira a la persona (en una etapa) y no tiene conversación. */
    conversacionId: number | null;
    disparadorId: string;
    /** Para la ficha («Por qué está aquí»): el nombre de la regla al moverla. */
    disparadorNombre?: string | null;
  }): Promise<ResultadoMovimiento> {
    const pipeline = await this.filaPipeline(datos.cuentaId, datos.pipelineId);
    return this.moverNucleo(
      { tipo: 'disparador', disparadorId: datos.disparadorId, disparadorNombre: datos.disparadorNombre ?? null },
      datos.cuentaId,
      pipeline,
      datos.persona,
      datos.etapaId,
      { comprobar: false, etapaId: null },
      'chatwoot',
      datos.conversacionId,
    );
  }

  /**
   * PIPELINE-AUTO (decisiones del equipo): mover por el
   * motor automático (`pipeline-automatico.ts`), sin sesión de nadie. Las
   * reglas de `moverNucleo` (pipeline activo, lead sin convertir, etapa del
   * pipeline, una persona en un solo pipeline, choque con otro movimiento) y,
   * además:
   * - `desdeEtapaId`: la etapa en la que el motor la vio (o `null`, sin
   *   posición). Si alguien la movió mientras tanto, `ErrorConflicto`: no se pisa.
   * - `soloSiAutomatica`: si mientras tanto una persona la fijó a mano,
   *   `ErrorConflicto` (salvo un avance claro, que el motor pide con `false`).
   * - La posición queda `fijada_a_mano = false` y el historial con
   *   `origen = 'automatico'` y `regla_auto` (solo códigos, nunca texto del cliente).
   */
  async moverAutomatico(datos: {
    cuentaId: string;
    pipelineId: string;
    etapaId: string;
    leadId: string;
    conversacionId: number | null;
    /** `regla.motivo` (p. ej. `asesoria.reserva_confirmada`). */
    regla: string;
    desdeEtapaId: string | null;
    soloSiAutomatica: boolean;
  }): Promise<ResultadoMovimiento> {
    const pipeline = await this.filaPipeline(datos.cuentaId, datos.pipelineId);
    return this.moverNucleo(
      { tipo: 'automatico', regla: datos.regla, soloSiAutomatica: datos.soloSiAutomatica },
      datos.cuentaId,
      pipeline,
      { tipo: 'lead', id: datos.leadId },
      datos.etapaId,
      { comprobar: true, etapaId: datos.desdeEtapaId },
      'automatico',
      datos.conversacionId,
    );
  }

  private async moverNucleo(
    quien: QuienMueve,
    cuentaId: string,
    pipeline: FilaPipeline,
    persona: PersonaPipeline,
    etapaId: string,
    desde: { comprobar: boolean; etapaId: string | null },
    origen: Origen,
    conversacionId: number | null,
  ): Promise<ResultadoMovimiento> {
    if (!pipeline.activo) throw new ErrorValidacion('Este pipeline está desactivado.', [{ campo: 'pipelineId', mensaje: 'Desactivado.' }]);
    if (persona.tipo !== pipeline.tipo_persona) {
      throw new ErrorValidacion(
        pipeline.tipo_persona === 'lead' ? 'Este pipeline es de leads: un cliente no entra en él.' : 'Este pipeline es de clientes: un lead no entra en él.',
        [{ campo: 'persona', mensaje: 'Tipo de persona distinto al del pipeline.' }],
      );
    }
    const tabla = persona.tipo === 'lead' ? 'leads' : 'clientes';
    const existe = await this.db.query(`SELECT 1 FROM ${tabla} WHERE id = $1 AND cuenta_id = $2${persona.tipo === 'lead' ? ' AND cliente_id IS NULL' : ''}`, [persona.id, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    const etapa = await this.db.query<{ nombre: string }>(
      `SELECT nombre FROM pipeline_etapas WHERE id = $1 AND pipeline_id = $2`,
      [etapaId, pipeline.id],
    );
    const etapaNombre = etapa.rows[0]?.nombre;
    if (etapaNombre === undefined) {
      throw new ErrorValidacion('Esa etapa no es de este pipeline.', [{ campo: 'etapaId', mensaje: 'Otra etapa de este pipeline.' }]);
    }

    const columna = persona.tipo === 'lead' ? 'lead_id' : 'cliente_id';
    // Quien no administra no saca a nadie de un pipeline que no ve. Una
    // regla nunca administra: mira con los equipos del pipeline destino.
    const actorId = quien.tipo === 'persona' ? quien.contexto.actor.id : null;
    // desde el menú de Chatwoot, el administrador de Chatwoot ve todo y un agente,
    // los pipelines de sus áreas sin equipos del CRM (`visibleChatwootSql`).
    const verTodos =
      quien.tipo === 'persona' ? await this.puede(quien.contexto, PERMISO_PIPELINE.administrar) : quien.tipo === 'chatwoot' ? quien.mirada.administrador : false;
    const visible =
      quien.tipo === 'persona' ? visibleSql('pl', '$3') : quien.tipo === 'chatwoot' ? visibleChatwootSql('pl', '$3') : visibleParaEquiposDeSql('pl', '$3');
    const visibleParam = quien.tipo === 'persona' ? actorId : quien.tipo === 'chatwoot' ? [...quien.mirada.areas] : pipeline.id;
    const cadena = quien.tipo === 'regla' ? quien.cadena : [];
    // PIPELINE-AUTO (057): solo el motor deja la posición sin fijar; una persona o una regla de etiqueta la fijan.
    const fijada = quien.tipo !== 'automatico';
    const reglaAuto = quien.tipo === 'automatico' ? quien.regla : null;
    let resultado: ResultadoMovimiento & { origenId: string | null; encoladas: number; temperatura?: { antes: string; despues: string } | null };
    try {
      resultado = await this.db.transaccion(async cliente => {
        if (persona.tipo === 'lead') {
          // Un lead que se está convirtiendo a la vez (`CasosCrm.convertirLead`)
          // no entra: se espera a que termine y se vuelve a mirar.
          const abierto = await cliente.query(`SELECT 1 FROM leads WHERE id = $1 AND cuenta_id = $2 AND cliente_id IS NULL FOR SHARE`, [persona.id, cuentaId]);
          if (abierto.rows.length === 0) throw new ErrorNoEncontrado();
        }
        // La posición de la persona en CUALQUIER pipeline de la cuenta: hay a lo
        // sumo una (v-07, índices únicos de la 030). Se bloquea para que dos
        // movimientos a la vez no la dejen en dos sitios ni en ninguno.
        const actual = await cliente.query<{ id: string; pipeline_id: string; pipeline_nombre: string; etapa_id: string; movido_en: Date | string; etapa_nombre: string; visible: boolean; fijada_a_mano: boolean }>(
          `SELECT p.id, p.pipeline_id, pl.nombre AS pipeline_nombre, p.etapa_id, p.movido_en, e.nombre AS etapa_nombre,
                  p.fijada_a_mano, ${visible} AS visible
           FROM pipeline_posiciones p
           JOIN pipeline_etapas e ON e.id = p.etapa_id
           JOIN pipelines pl ON pl.id = p.pipeline_id
           WHERE p.cuenta_id = $1 AND p.${columna} = $2 FOR UPDATE OF p`,
          [cuentaId, persona.id, visibleParam],
        );
        const fila = actual.rows[0];
        if (fila && fila.pipeline_id !== pipeline.id && !verTodos && fila.visible !== true) {
          throw new ErrorProhibido(
            quien.tipo === 'regla'
              ? 'La persona está en un pipeline de otro equipo: la regla no la mueve.'
              : quien.tipo === 'disparador'
                ? 'La persona está en un pipeline de otro equipo: el disparador no la mueve.'
              : 'Esta persona está en un pipeline de otro equipo: no puedes moverla.',
          );
        }
        if (fila && fila.pipeline_id === pipeline.id && fila.etapa_id === etapaId) {
          // Ya está ahí: nada que mover ni que registrar (un doble clic o un reintento no deja historia).
          return { pipelineId: pipeline.id, etapaId, cambio: false, desde: new Date(fila.movido_en).toISOString(), pipelineAnteriorId: null, origenId: etapaId, encoladas: 0 };
        }
        if (desde.comprobar && (fila?.etapa_id ?? null) !== desde.etapaId) {
          throw new ErrorConflicto('Otra persona movió esta tarjeta mientras tanto. Recarga para ver dónde está.');
        }
        // PIPELINE-AUTO: una persona la fijó entre la foto del motor y ahora (un movimiento de ida y vuelta).
        if (quien.tipo === 'automatico' && quien.soloSiAutomatica && fila?.fijada_a_mano === true) {
          throw new ErrorConflicto('Una persona movió esta tarjeta: el pipeline automático no la toca.');
        }
        // En otro pipeline: se traslada. Sale del anterior (su historial allí se
        // queda) y entra en este, todo en esta transacción.
        const traslado = fila !== undefined && fila.pipeline_id !== pipeline.id;
        let desdeIso: string;
        if (fila && !traslado) {
          const cambio = await cliente.query<{ movido_en: Date | string }>(
            `UPDATE pipeline_posiciones SET etapa_id = $3, movido_por = $4, movido_en = now(), fijada_a_mano = $5
             WHERE id = $1 AND etapa_id = $2 RETURNING movido_en`,
            [fila.id, fila.etapa_id, etapaId, actorId, fijada],
          );
          desdeIso = new Date(cambio.rows[0]!.movido_en).toISOString();
        } else {
          if (fila && traslado) {
            await cliente.query(`DELETE FROM pipeline_posiciones WHERE id = $1`, [fila.id]);
          }
          const nueva = await cliente.query<{ movido_en: Date | string }>(
            `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, ${columna}, etapa_id, movido_por, fijada_a_mano)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT DO NOTHING RETURNING movido_en`,
            [randomUUID(), pipeline.id, cuentaId, persona.tipo, persona.id, etapaId, actorId, fijada],
          );
          // Otra pestaña la metió a la vez (en este pipeline o en otro): que se
          // recargue, no se pisa. Si era un traslado, la transacción devuelve a
          // la persona a su pipeline anterior.
          if (nueva.rows.length === 0) throw new ErrorConflicto('Otra persona movió esta tarjeta mientras tanto. Recarga para ver dónde está.');
          desdeIso = new Date(nueva.rows[0]!.movido_en).toISOString();
        }
        const movimientoId = randomUUID();
        await cliente.query(
          `INSERT INTO pipeline_movimientos (id, cuenta_id, pipeline_id, tipo_persona, ${columna},
             etapa_origen_id, etapa_origen_nombre, en_origen_desde, etapa_destino_id, etapa_destino_nombre, origen, movido_por,
             tipo, pipeline_origen_id, pipeline_origen_nombre, regla_auto, disparador_id, disparador_nombre, regla_etiqueta)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
          [
            movimientoId,
            cuentaId,
            pipeline.id,
            persona.tipo,
            persona.id,
            fila?.etapa_id ?? null,
            fila?.etapa_nombre ?? null,
            fila ? new Date(fila.movido_en).toISOString() : null,
            etapaId,
            etapaNombre,
            origen,
            actorId,
            traslado ? 'cambio_de_pipeline' : 'etapa',
            traslado ? fila!.pipeline_id : null,
            traslado ? fila!.pipeline_nombre : null,
            reglaAuto,
            // 180: qué regla la movió, para «Por qué está aquí» en la ficha (solo nombres de reglas).
            quien.tipo === 'disparador' ? quien.disparadorId : null,
            quien.tipo === 'disparador' ? (quien.disparadorNombre ?? null)?.slice(0, 80) ?? null : null,
            quien.tipo === 'regla' ? quien.etiqueta.slice(0, 50) : null,
          ],
        );
        // las acciones de la etapa destino, en ESTA transacción. Apagado
        // (por defecto, hasta), no se encola nada.
        // [: ¿el motor dispara acciones de etapa? Por defecto no] (auditoría PIPELINE-AUTO):
        // un movimiento automático no encola acciones de etapa, SALVO «Marcar como cliente» (quien
        // queda con una cita, la agende la IA o una asesora, pasa a Clientes por la misma acción de la etapa).
        const encoladas = accionesEncendidas()
          ? await encolarAccionesDeEtapa(cliente, {
              ...(origen === 'automatico' ? { soloTipos: ['marcar_cliente'] } : {}),
              cuentaId,
              pipelineId: pipeline.id,
              pipelineNombre: pipeline.nombre,
              etapaId,
              etapaNombre,
              movimientoId,
              persona,
              conversacionId,
              origen,
              actorId,
              cadena,
            })
          : 0;
        return {
          pipelineId: pipeline.id,
          etapaId,
          cambio: true,
          desde: desdeIso,
          pipelineAnteriorId: traslado ? fila!.pipeline_id : null,
          origenId: fila?.etapa_id ?? null,
          encoladas,
          // una persona movió la tarjeta (no el motor): la temperatura puesta a mano vuelve a ser automática.
          temperatura: persona.tipo === 'lead' && quien.tipo !== 'automatico' && quien.tipo !== 'disparador' ? await soltarTemperaturaPorCambioDeEtapa(cliente, cuentaId, persona.id) : null,
        };
      });
    } catch (error) {
      // La etapa se borró entre la lectura y la escritura.
      if (ES_VIOLACION_FORANEA(error)) throw new ErrorConflicto('Esa etapa ya no existe. Recarga el pipeline.');
      throw error;
    }

    const { origenId, encoladas, temperatura, ...salida } = resultado;
    if (salida.cambio && temperatura) {
      await this.auditor.registrar({
        cuentaId,
        actorId,
        accion: 'lead_temperatura_automatica',
        recurso: 'lead',
        recursoId: persona.id,
        solicitudId: randomUUID(),
        antes: { nivel: temperatura.antes, fijada: true },
        despues: { nivel: temperatura.despues, fijada: false, vista: 'cambio_de_etapa', etapaId },
      });
    }
    if (salida.cambio) {
      const conAcciones = encoladas > 0 ? { accionesEncoladas: encoladas } : {};
      const porRegla =
        quien.tipo === 'regla'
          ? { regla: quien.reglaId, etiqueta: quien.etiqueta, profundidad: quien.cadena.length }
          : quien.tipo === 'automatico'
            ? { reglaAuto: quien.regla }
            : quien.tipo === 'disparador'
              ? { disparador: quien.disparadorId }
              : {};
      // quién movió desde el menú de Chatwoot (su id de Chatwoot, nunca su nombre: el auditor lo quitaría).
      const porChatwoot =
        quien.tipo === 'chatwoot'
          ? { vista: quien.vista ?? 'menu_chatwoot', chatwootUsuarioId: quien.mirada.usuarioId, chatwootAdministrador: quien.mirada.administrador }
          : {};
      const antes = { pipelineId: salida.pipelineAnteriorId ?? pipeline.id, etapaId: origenId };
      const despues = salida.pipelineAnteriorId
        ? { pipelineId: pipeline.id, etapaId, origen, tipo: 'cambio_de_pipeline', ...conAcciones, ...porRegla, ...porChatwoot }
        : { pipelineId: pipeline.id, etapaId, origen, ...conAcciones, ...porRegla, ...porChatwoot };
      if (quien.tipo === 'persona') {
        await this.registrar(quien.contexto, cuentaId, 'pipeline_persona_movida', persona.tipo, persona.id, antes, despues);
      } else {
        await this.auditor.registrar({
          cuentaId,
          actorId: null,
          accion: 'pipeline_persona_movida',
          recurso: persona.tipo,
          recursoId: persona.id,
          solicitudId: randomUUID(),
          antes,
          despues,
        });
      }
    }
    return salida;
  }

  //****************************//
  //****  Lectura y apoyo  ****//
  //****************************//

  private async conEtapas(pipelines: FilaPipeline[]): Promise<PipelineVista[]> {
    if (pipelines.length === 0) return [];
    const etapas = await this.db.query<FilaEtapa>(
      `SELECT id, pipeline_id, nombre, orden, color, provisional, resultado FROM pipeline_etapas
       WHERE pipeline_id = ANY($1::uuid[]) ORDER BY orden`,
      [pipelines.map(p => p.id)],
    );
    return pipelines.map(p => ({
      id: p.id,
      nombre: p.nombre,
      // QA: la descripción sembrada llevaba «» y «»; el negocio no ve referencias internas.
      descripcion: p.descripcion,
      equipo: p.equipo,
      tipoPersona: p.tipo_persona,
      activo: p.activo,
      orden: Number(p.orden),
      etapas: etapas.rows.filter(e => e.pipeline_id === p.id).map(vistaEtapa),
    }));
  }

  /**
   * El único pipeline en el que está la persona, o `null`. Si está en uno
   * desactivado, ese también se devuelve: sigue ahí hasta que la lleven a otro.
   */
  private async posicionActual(cuentaId: string, persona: PersonaPipeline, activos: PipelineVista[]): Promise<PosicionActual | null> {
    const columna = persona.tipo === 'lead' ? 'lead_id' : 'cliente_id';
    const fila = await this.db.query<{ pipeline_id: string; etapa_id: string; movido_en: Date | string }>(
      `SELECT pipeline_id, etapa_id, movido_en FROM pipeline_posiciones WHERE cuenta_id = $1 AND ${columna} = $2`,
      [cuentaId, persona.id],
    );
    const posicion = fila.rows[0];
    if (!posicion) return null;
    const pipeline = activos.find(p => p.id === posicion.pipeline_id) ?? (await this.unPipeline(cuentaId, posicion.pipeline_id));
    return { pipeline, etapaId: posicion.etapa_id, desde: new Date(posicion.movido_en).toISOString() };
  }

  private async unPipeline(cuentaId: string, pipelineId: string): Promise<PipelineVista> {
    const [vista] = await this.conEtapas([await this.filaPipeline(cuentaId, pipelineId)]);
    if (!vista) throw new ErrorNoEncontrado();
    return vista;
  }

  /** El pipeline, si es de la cuenta; si no, 404 (no se distingue «de otra cuenta» de «no existe»). */
  private async filaPipeline(cuentaId: string, pipelineId: string): Promise<FilaPipeline> {
    const fila = await this.db.query<FilaPipeline>(
      `SELECT id, nombre, descripcion, equipo, tipo_persona, activo, orden FROM pipelines WHERE id = $1 AND cuenta_id = $2`,
      [pipelineId, cuentaId],
    );
    const pipeline = fila.rows[0];
    if (!pipeline) throw new ErrorNoEncontrado('No encontramos ese pipeline.');
    return pipeline;
  }

  /**
   * El pipeline estándar, el que mueve el motor automático. La regla vive en
   * `pipelineEstandar()`; aquí solo se llama. Import diferido a propósito:
   * `pipeline-estandar.ts` (y `pipeline-automatico.ts`, que él importa) inyectan
   * esta clase, y un import estático haría un ciclo en el que, según qué archivo
   * cargue primero, su `@Inject(CasosPipelineAsesoras)` leería la clase sin definir.
   */
  private async pipelineEstandarDe(cuentaId: string) {
    const { pipelineEstandar } = await import('./pipeline-estandar');
    return pipelineEstandar(this.db, cuentaId);
  }

  /** ¿Tiene etapas con reglas del pipeline automático (`pipeline_etapa_auto`)? */
  private async tieneReglasAutomaticas(pipelineId: string): Promise<boolean> {
    const r = await this.db.query(`SELECT 1 FROM pipeline_etapa_auto WHERE pipeline_id = $1 LIMIT 1`, [pipelineId]);
    return (r.rowCount ?? 0) > 0;
  }

  private async filaEtapaOpcional(cuentaId: string, etapaId: string): Promise<FilaEtapa | null> {
    const fila = await this.db.query<FilaEtapa>(
      `SELECT e.id, e.pipeline_id, e.nombre, e.orden, e.color, e.provisional, e.resultado
       FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
       WHERE e.id = $1 AND p.cuenta_id = $2`,
      [etapaId, cuentaId],
    );
    return fila.rows[0] ?? null;
  }

  private async filaEtapa(cuentaId: string, etapaId: string): Promise<FilaEtapa> {
    const etapa = await this.filaEtapaOpcional(cuentaId, etapaId);
    if (!etapa) throw new ErrorNoEncontrado('No encontramos esa etapa.');
    return etapa;
  }

  private tarjeta(fila: FilaTarjeta, verTemperatura: boolean, ahora: number, indice: IndiceConversaciones | null = null): TarjetaPipeline {
    const persona: PersonaPipeline = fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! };
    const convs = indice ? conversacionesDePersona(indice, [persona.id], (persona.tipo === 'lead' ? fila.hash_lead : fila.hash_cliente) ?? null) : [];
    const lineas = convs.length > 0 && this.sincronizador ? lineasDeConversaciones(convs, id => this.sincronizador!.nombreBandeja(id)) : [];
    const desde = new Date(fila.movido_en);
    const nombre = persona.tipo === 'lead'
      ? this.descifrar(fila.nombre_lead)
      : [this.descifrar(fila.nombres_cliente), this.descifrar(fila.apellido_cliente)].filter(Boolean).join(' ');
    return {
      tipo: persona.tipo,
      id: persona.id,
      nombre,
      temperatura: verTemperatura ? fila.nivel : null,
      desde: desde.toISOString(),
      diasEnEtapa: Math.max(0, Math.floor((ahora - desde.getTime()) / DIA_MS)),
      rutaCrm: rutaCrm(persona),
      // PIPELINE-AUTO: la colocó el motor (la marca discreta del tablero).
      ...(fila.fijada_a_mano === false ? { automatica: true as const } : {}),
      ...(lineas.length > 0 ? { lineas } : {}),
    };
  }

  private async nombreDe(cuentaId: string, persona: PersonaPipeline): Promise<string> {
    if (persona.tipo === 'lead') {
      const fila = await this.db.query<{ n: string }>(`SELECT nombre_cifrado AS n FROM leads WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
      return this.descifrar(fila.rows[0]?.n ?? null);
    }
    const fila = await this.db.query<{ n: string; a: string }>(
      `SELECT nombres_cifrado AS n, primer_apellido_cifrado AS a FROM clientes WHERE id = $1 AND cuenta_id = $2`,
      [persona.id, cuentaId],
    );
    return [this.descifrar(fila.rows[0]?.n ?? null), this.descifrar(fila.rows[0]?.a ?? null)].filter(Boolean).join(' ');
  }

  private descifrar(valor: string | null): string {
    return valor ? this.cifrador.descifrar(valor) : '';
  }

  /**
   * quien no administra solo ve y mueve en los pipelines sin equipos o
   * de sus equipos. Si no lo ve, 404 (como uno de otra cuenta: no se dice que
   * existe).
   */
  private async exigirVisible(contexto: Contexto, pipelineId: string): Promise<void> {
    if (await this.puede(contexto, PERMISO_PIPELINE.administrar)) return;
    if (!(await pipelineVisible(this.db, pipelineId, contexto.actor.id))) {
      throw new ErrorNoEncontrado('No encontramos ese pipeline.');
    }
  }

  /** lo mismo para quien mira desde el menú de Chatwoot (`visibleChatwootSql`). Si no lo ve, 404. */
  private async exigirVisibleChatwoot(mirada: MiradaChatwoot, pipelineId: string): Promise<void> {
    if (mirada.administrador) return;
    const r = await this.db.query<{ visible: boolean }>(
      `SELECT ${visibleChatwootSql('p', '$2')} AS visible FROM pipelines p WHERE p.id = $1`,
      [pipelineId, [...mirada.areas]],
    );
    if (r.rows[0]?.visible !== true) throw new ErrorNoEncontrado('No encontramos ese pipeline.');
  }

  /** El ámbito de Leads o Clientes con que se ven las tarjetas de un pipeline de ese tipo (`ambito-propios.ts`). */
  private async alcancePersonas(contexto: Contexto, tipo: TipoPersonaPipeline): Promise<AlcancePersonas> {
    const ambito = await ambitoDeRuta(this.db, contexto, [tipo === 'lead' ? 'lead:leer' : 'cliente:leer']);
    return { ambito, usuarioId: contexto.actor.id };
  }

  /** Ver los nombres de las personas exige además leer leads o clientes, como la Ficha CRM. */
  private async exigirVerPersonas(contexto: Contexto, tipo: TipoPersonaPipeline): Promise<void> {
    if (!(await this.puede(contexto, tipo === 'lead' ? 'lead:leer' : 'cliente:leer'))) throw new ErrorProhibido();
  }

  private async exigir(contexto: Contexto, permiso: CodigoPermiso): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await this.puede(contexto, permiso))) throw new ErrorProhibido();
    return cuentaId;
  }

  private puede(contexto: Contexto, permiso: CodigoPermiso): Promise<boolean> {
    return puedeEfectivo(this.db, contexto, permiso);
  }

  private registrar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recurso: string,
    recursoId: string | null,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    return this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion, recurso, recursoId, solicitudId: contexto.solicitudId, antes, despues });
  }
}

function vistaEtapa(fila: FilaEtapa): EtapaPipelineVista {
  return { id: fila.id, nombre: fila.nombre, orden: Number(fila.orden), color: fila.color, provisional: fila.provisional, resultado: fila.resultado ?? null };
}

function rutaCrm(persona: PersonaPipeline): string {
  return `/panel/${persona.tipo === 'cliente' ? 'clientes' : 'leads'}?ficha=${encodeURIComponent(persona.id)}`;
}

/** El nombre para comparar la confirmación: sin espacios de más ni mayúsculas (como el índice único de la 029). */
function normalizarNombre(nombre: string): string {
  return nombre.trim().replace(/\s+/g, ' ').toLowerCase();
}

function sinDestino(pipeline: FilaPipeline): { motivo: BloqueoEliminarPipeline; mensaje: string } {
  const de = pipeline.tipo_persona === 'lead' ? 'leads' : 'clientes';
  return {
    motivo: 'sin_destino',
    mensaje: `Este pipeline tiene personas y no hay otro pipeline activo de ${de} con etapas al que pasarlas. Crea o muestra uno antes de eliminarlo.`,
  };
}
