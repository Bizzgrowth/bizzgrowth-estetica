import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AvisoContenido,
  CategoriaPlantilla,
  ComponentePlantillaMeta,
  EstadoMetaPlantillas,
  EstadoPlantilla,
  ListaPlantillasWhatsapp,
  OrigenPlantilla,
  PlantillaEliminada,
  PlantillaImportada,
  PlantillaWhatsappVista,
  ResultadoImportacionPlantillas,
  ResultadoRetiroPlantillas,
  ResultadoSincronizacionPlantillas,
} from '../../comun/contratos';
import {
  CATEGORIAS_PLANTILLA,
  FORMATO_NOMBRE_PLANTILLA,
  INTERRUPTOR_PLANTILLAS_META,
  LARGO_CUERPO_PLANTILLA,
  TEXTO_AVISO_REVISADO,
  variablesDelCuerpo,
  variablesEnOrden,
} from '../../comun/contratos';
import {
  CLIENTE_META_PLANTILLAS,
  type ClienteMetaPlantillas,
  configuracionMeta,
  interruptorPlantillasMeta,
  type RespuestaMeta,
  VARIABLES_META,
} from '../../integraciones/meta-plantillas';
import { bandejasDePlantillas, faltaParaLeerPlantillas, LECTOR_PLANTILLAS_BANDEJA, type LectorPlantillasBandeja, VARIABLE_BANDEJA_PLANTILLAS } from '../../integraciones/chatwoot-plantillas';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
// los montos ya no frenan una plantilla; lo sensible es un aviso, el mismo que ve quien aprueba la campaña.
import { avisosDeContenido, claveAviso, conteoDeAvisos } from '../supervision/campanas-contenido';
// R3 F-CW-CAMP (F-18): la fecha del cuerpo coincide con su día de la semana.
import { fechasIncoherentes, textoFechasIncoherentes } from '../supervision/campanas-fechas';
// plantillas aprobadas en Meta leídas de la bandeja de Chatwoot (solo lectura hacia fuera).
import { avisosDeCampana, bloqueosDeCampana, estadoDesdeMeta, type PlantillaDeBandeja, plantillaDesdeBandeja } from './importar-de-bandeja';

/**
 * QA: el nombre de una línea de Chatwoot por su bandeja (la foto del CRM, `SincronizadorChatwoot`), para
 * enseñar el nombre de la línea y no el número de bandeja. Opcional: sin él, la vista lleva `lineaNombre: null`.
 */
export const NOMBRES_LINEA_PLANTILLAS = Symbol('NOMBRES_LINEA_PLANTILLAS');
export interface NombresLineaPlantillas {
  nombreBandeja(id: number): string;
}

/** Entorno que leen los casos de uso (las pruebas pasan uno propio). */
export const ENTORNO_PLANTILLAS = Symbol('EntornoPlantillas');

/** Marca de los datos inventados (CIERRE): `ejemplo_` en el nombre de Meta y `[EJEMPLO]` en la descripción. */
export const PREFIJO_EJEMPLO = 'ejemplo_';
export const MARCA_EJEMPLO = '[EJEMPLO]';

/** `MEJORAS_PLANTILLAS_META` vacío o 0.: sin el nombre de la variable ni la decisión en la pantalla. */
export const META_APAGADO =
  'El envío de plantillas a Meta está apagado en el servidor: las plantillas se guardan como borrador y no salen del CRM.';
export const META_SIN_CONFIGURAR = 'Falta conectar el CRM con Meta: no se puede enviar ni sincronizar plantillas.';
export const EJEMPLO_NO_SALE = 'Es una plantilla de ejemplo ([EJEMPLO]): nunca se envía a Meta. Crea una plantilla real.';
/** una plantilla leída de la bandeja ya está en Meta. */
export const YA_ESTA_EN_META = 'Esta plantilla ya está en Meta: se leyó de la línea de WhatsApp en Chatwoot. No se vuelve a mandar.';
export const LECTOR_SIN_CONFIGURAR = 'Falta configurar la lectura de plantillas desde Chatwoot: no se leyó nada.';
/** la bandeja pedida no está entre las que lee el CRM. */
export function bandejaNoPermitida(pedida: string, permitidas: readonly string[]): string {
  return `El CRM no lee la línea ${pedida.slice(0, 20)} (lee ${permitidas.join(', ')}). No se leyó nada: elige una de esas líneas.`;
}
/** A-T34: la bandeja devolvió plantillas, pero ninguna se puede guardar. */
export const BANDEJA_SIN_VALIDAS = 'No se pudo leer ninguna plantilla de la línea. No se cambió nada (ni se inactivó ninguna).';
export const BANDEJA_SIN_PLANTILLAS =
  'La línea no devolvió ninguna plantilla. No se cambió nada: una lista vacía no basta para dar por inactivas las que ya tiene el CRM (Chatwoot conserva la lista anterior si Meta falla). Revisa la bandeja en Chatwoot.';

/**
 * («Permitir con aviso»): lo sensible del cuerpo y de los
 * ejemplos de sus variables (los ejemplos también van a Meta), como avisos. Un
 * precio, un monto o una oferta no dan aviso. Hasta esto impedía crear la
 * plantilla y mandarla a Meta (`contenidoNoPermitido`).
 */
export function avisosDePlantilla(cuerpo: string, ejemplos: readonly string[]): AvisoContenido[] {
  const vistos = new Map<string, AvisoContenido>();
  for (const aviso of [...avisosDeContenido(cuerpo), ...ejemplos.flatMap(ejemplo => avisosDeContenido(ejemplo))]) {
    if (!vistos.has(claveAviso(aviso))) vistos.set(claveAviso(aviso), aviso);
  }
  return [...vistos.values()];
}

/** lo que responde «Enviar a Meta» si la plantilla tiene avisos y no llega la marca de revisado. */
export function avisoPlantillaSinMarcar(avisos: readonly AvisoContenido[]): string {
  const cuantos = avisos.length === 1 ? 'un aviso' : `${avisos.length} avisos`;
  return `Esta plantilla tiene ${cuantos} para revisar (${avisos.map(a => `«${a.fragmento}»`).join(', ')}). Léelo y, si está bien así, marca «${TEXTO_AVISO_REVISADO}» para mandarla a Meta.`;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ES_IDIOMA = /^[a-z]{2,3}(_[A-Za-z0-9]{2,4})?$/;
const ES_VIOLACION_UNICA = (error: unknown) => (error as { code?: string } | null)?.code === '23505';

// la tabla Meta → CRM vive en `importar-de-bandeja.ts` y la usan las dos lecturas.
export { estadoDesdeMeta };

function categoriaDesdeMeta(category: string | undefined): CategoriaPlantilla | null {
  const valor = (category ?? '').toLowerCase();
  return (CATEGORIAS_PLANTILLA as readonly string[]).includes(valor) ? (valor as CategoriaPlantilla) : null;
}

interface FilaPlantilla {
  id: string;
  nombre: string;
  categoria: CategoriaPlantilla;
  categoria_meta: CategoriaPlantilla | null;
  idioma: string;
  cuerpo: string;
  ejemplos: unknown;
  descripcion: string | null;
  estado: EstadoPlantilla;
  estado_meta: string | null;
  motivo_meta: string | null;
  meta_id: string | null;
  enviada_en: Date | string | null;
  sincronizada_en: Date | string | null;
  creada_en: Date | string;
  autor: string | null;
  /** (050). */
  origen: OrigenPlantilla;
  activa: boolean;
  componentes: unknown;
  /** la bandeja (WABA) de la que se leyó; `null` en las del CRM que nunca se leyeron de una. */
  bandeja_origen: string | null;
}

/**
 * Plantillas de WhatsApp desde el CRM (opción por defecto).
 *
 * «Necesito que podamos crearlo fuera de [Meta]… porque si lo dejamos solo por
 * meta, solo yo los podría» [ENT l.780–782]; «y que yo pueda seleccionar la
 * categoría» [ENT l.786]; «no sea que queramos mandar una utilidad y estemos
 * mandando una de marketing que cuesta cuatro veces más» [ENT l.793].
 *
 * - Crear: como **borrador**, con la categoría **obligatoria** (marketing,
 *   utilidad o autenticación), el idioma, el cuerpo con sus variables {{n}} y
 * un ejemplo por variable. Precios y ofertas sí; lo sensible es un
 *   aviso que se marca como revisado al mandarla a Meta.
 * - «Enviar a Meta para revisión» y «Sincronizar estado» van detrás de
 *   `MEJORAS_PLANTILLAS_META` (apagado por defecto): apagado, NO se llama a
 *   Meta y se dice por qué.
 * - Una campaña solo usa plantillas `aprobada` (`casos-campanas.ts`).
 * - Un dato de ejemplo (`ejemplo_…` / `[EJEMPLO]`) nunca sale a Meta.
 * la vista no lleva costo por mensaje ni por categoría.
 */
@Injectable()
export class CasosPlantillasWhatsapp {
  private readonly entorno: NodeJS.ProcessEnv;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    @Optional() @Inject(CLIENTE_META_PLANTILLAS) private readonly meta?: ClienteMetaPlantillas | null,
    @Optional() @Inject(ENTORNO_PLANTILLAS) entorno?: NodeJS.ProcessEnv | null,
    // lector de la bandeja de Chatwoot (solo GET). Sin él, importar dice qué falta.
    @Optional() @Inject(LECTOR_PLANTILLAS_BANDEJA) private readonly lector?: LectorPlantillasBandeja | null,
    @Optional() @Inject(NOMBRES_LINEA_PLANTILLAS) private readonly nombresLinea?: NombresLineaPlantillas | null,
  ) {
    this.entorno = entorno ?? process.env;
  }

  /** ¿Se puede hablar con Meta ahora? Si no, por qué. */
  estadoMeta(): EstadoMetaPlantillas {
    const encendido = interruptorPlantillasMeta(this.entorno) === 'encendido';
    const configurado = configuracionMeta(this.entorno) !== null && Boolean(this.meta);
    return {
      encendido,
      configurado,
      motivo: !encendido ? META_APAGADO : !configurado ? META_SIN_CONFIGURAR : null,
      variable: INTERRUPTOR_PLANTILLAS_META,
    };
  }

  /**
   * `para = 'campana'` deja solo las que pueden salir por la bandeja de campañas
   * (`CRM_ENVIO_CAMPANAS_BANDEJA`): las leídas de esa bandeja y las del CRM que nunca se leyeron de una (esas las comprueba
   * el envío en la bandeja antes de escribir). Una plantilla de otra WABA (la de otra línea si las campañas salen por esta) no se
   * ofrece: Meta la rechazaría por esa línea.
   */
  async listar(contexto: Contexto, para?: string): Promise<ListaPlantillasWhatsapp> {
    const cuentaId = exigirCuenta(contexto);
    const campanas = this.bandejaCampanas();
    const soloCampana = para === 'campana' && campanas !== null;
    const filas = await this.db.query<FilaPlantilla>(
      `SELECT t.id, t.nombre, t.categoria, t.categoria_meta, t.idioma, t.cuerpo, t.ejemplos, t.descripcion, t.estado,
              t.estado_meta, t.motivo_meta, t.meta_id, t.enviada_en, t.sincronizada_en, t.creada_en,
              t.origen, t.activa, t.componentes, t.bandeja_origen, u.nombre_completo AS autor
       FROM plantillas_whatsapp t LEFT JOIN usuarios u ON u.id = t.creada_por
       WHERE t.cuenta_id = $1 ${soloCampana ? 'AND (t.bandeja_origen = $2 OR t.bandeja_origen IS NULL)' : ''}
       ORDER BY t.creada_en DESC, t.id`,
      soloCampana ? [cuentaId, campanas] : [cuentaId],
    );
    return {
      items: filas.rows.map(fila => ({ ...vista(fila), lineaNombre: this.lineaNombre(fila.bandeja_origen) })),
      meta: this.estadoMeta(),
      bandejas: { campanas, lectura: bandejasDePlantillas(this.entorno).bandejas },
    };
  }

  /** QA: el nombre de la línea en Chatwoot, o `null` si no se conoce (nunca «Bandeja 4»). */
  private lineaNombre(bandeja: string | null): string | null {
    if (!bandeja || !this.nombresLinea || !/^\d+$/.test(bandeja)) return null;
    try {
      const nombre = this.nombresLinea.nombreBandeja(Number(bandeja)).trim();
      return nombre && !/^bandeja \d+$/i.test(nombre) ? nombre : null;
    } catch {
      return null;
    }
  }

  /**
   * QA: corregir un **borrador** del CRM antes de mandarlo a Meta. Lo que ya está en Meta (enviado o
   * leído de la bandeja) no se edita aquí: Meta lo revisó así y una campaña lo usa tal cual; se crea otra.
   */
  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<PlantillaWhatsappVista> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.fila(cuentaId, id);
    if (fila.origen !== 'crm' || fila.estado !== 'borrador') {
      throw new ErrorReglaNegocio('Solo se edita una plantilla en borrador. Lo que ya está en Meta no se cambia: crea otra.');
    }
    const datos = leerPlantilla(cuerpo);
    const repetida = await this.db.query(
      `SELECT 1 FROM plantillas_whatsapp WHERE cuenta_id = $1 AND nombre = $2 AND idioma = $3 AND id <> $4 LIMIT 1`,
      [cuentaId, datos.nombre, datos.idioma, id],
    );
    if (repetida.rows.length > 0) {
      throw new ErrorConflicto('Ya hay una plantilla con ese nombre en ese idioma.', [{ campo: 'nombre', mensaje: 'Repetido en ese idioma.' }]);
    }
    await this.db.query(
      `UPDATE plantillas_whatsapp
       SET nombre = $3, categoria = $4, idioma = $5, cuerpo = $6, ejemplos = $7::jsonb, descripcion = $8, actualizado_en = now()
       WHERE id = $1 AND cuenta_id = $2 AND estado = 'borrador'`,
      [id, cuentaId, datos.nombre, datos.categoria, datos.idioma, datos.cuerpo, JSON.stringify(datos.ejemplos), datos.descripcion],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantilla_whatsapp_editada',
      recurso: 'plantilla_whatsapp',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { nombre: fila.nombre, categoria: fila.categoria, idioma: fila.idioma },
      despues: { nombre: datos.nombre, categoria: datos.categoria, idioma: datos.idioma },
    });
    return this.una(cuentaId, id);
  }

  /**
   * QA: quitar una plantilla de la lista del CRM. No se puede si una campaña la usa (la campaña
   * guarda con qué plantilla salió). Si ya estaba en Meta, allí sigue: el CRM no borra plantillas en Meta.
   */
  async eliminar(contexto: Contexto, id: string): Promise<PlantillaEliminada> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.fila(cuentaId, id);
    const enUso = await this.db.query<{ nombre: string }>(
      `SELECT nombre FROM campanas WHERE cuenta_id = $1 AND plantilla_id = $2 ORDER BY creada_en DESC LIMIT 1`,
      [cuentaId, id],
    );
    if (enUso.rows[0]) {
      throw new ErrorConflicto(`No se puede eliminar: la usa la campaña «${enUso.rows[0].nombre}».`, [
        { campo: 'plantilla', mensaje: 'La usa una campaña.' },
      ]);
    }
    await this.db.query(`DELETE FROM plantillas_whatsapp WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const seguiaEnMeta = fila.origen === 'meta' || fila.meta_id !== null;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantilla_whatsapp_eliminada',
      recurso: 'plantilla_whatsapp',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { nombre: fila.nombre, idioma: fila.idioma, estado: fila.estado, origen: fila.origen, bandeja: fila.bandeja_origen },
      despues: { seguiaEnMeta },
    });
    return { eliminada: true, seguiaEnMeta };
  }

  /** la bandeja de campañas (`CRM_ENVIO_CAMPANAS_BANDEJA`), o `null` si no está. */
  private bandejaCampanas(): string | null {
    const valor = (this.entorno[VARIABLE_BANDEJA_PLANTILLAS] ?? '').trim();
    return /^\d+$/.test(valor) ? valor : null;
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<PlantillaWhatsappVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = leerPlantilla(cuerpo);
    const id = randomUUID();
    // (103): el único por nombre e idioma pasó a ser por bandeja; una del CRM sigue sin poder repetir el nombre de
    // ninguna (Meta lo rechazaría en su WABA y la lista sería ambigua).
    const repetida = await this.db.query(`SELECT 1 FROM plantillas_whatsapp WHERE cuenta_id = $1 AND nombre = $2 AND idioma = $3 LIMIT 1`, [
      cuentaId,
      datos.nombre,
      datos.idioma,
    ]);
    if (repetida.rows.length > 0) {
      throw new ErrorConflicto('Ya hay una plantilla con ese nombre en ese idioma.', [{ campo: 'nombre', mensaje: 'Repetido en ese idioma.' }]);
    }
    try {
      await this.db.query(
        `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, descripcion, estado, creada_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'borrador', $9)`,
        [id, cuentaId, datos.nombre, datos.categoria, datos.idioma, datos.cuerpo, JSON.stringify(datos.ejemplos), datos.descripcion, contexto.actor.id],
      );
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) {
        throw new ErrorConflicto('Ya hay una plantilla con ese nombre en ese idioma.', [{ campo: 'nombre', mensaje: 'Repetido en ese idioma.' }]);
      }
      throw error;
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantilla_whatsapp_creada',
      recurso: 'plantilla_whatsapp',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { nombre: datos.nombre, categoria: datos.categoria, idioma: datos.idioma },
    });
    return this.una(cuentaId, id);
  }

  /**
   * «Enviar a Meta para revisión». Apagado: no llama a Meta, lo dice y lo deja auditado.
   * con avisos de contenido, solo con `avisoRevisado: true` («Lo revisé, apruebo el texto así»).
   */
  async enviarAMeta(contexto: Contexto, id: string, cuerpo?: unknown): Promise<PlantillaWhatsappVista> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.fila(cuentaId, id);
    const negarse = async (accion: string, motivo: string): Promise<never> => {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion,
        recurso: 'plantilla_whatsapp',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        despues: { motivo },
      });
      throw new ErrorReglaNegocio(motivo);
    };

    if (esEjemplo(fila)) return negarse('plantilla_meta_ejemplo', EJEMPLO_NO_SALE);
    // la que se leyó de la bandeja ya está en Meta; antes que el contenido, para no dar un motivo equivocado.
    if (fila.origen === 'meta') return negarse('plantilla_meta_ya_en_meta', YA_ESTA_EN_META);
    // R3 F-CW-CAMP (F-18): también la fecha, contada desde hoy: lo que iba a ser «viernes 25» pudo dejar de serlo.
    const fechas = fechasIncoherentes(fila.cuerpo, new Date());
    if (fechas.length > 0) return negarse('plantilla_meta_fecha_incoherente', textoFechasIncoherentes(fechas));
    const estado = this.estadoMeta();
    if (!estado.encendido) return negarse('plantilla_meta_apagado', META_APAGADO);
    if (!estado.configurado || !this.meta) return negarse('plantilla_meta_sin_configurar', META_SIN_CONFIGURAR);
    if (fila.estado !== 'borrador') {
      throw new ErrorReglaNegocio('Solo se envía a revisión una plantilla en borrador. Para corregir una rechazada, crea otra.');
    }
    // (después de lo que dice por qué no se puede mandar): lo sensible no impide mandarla, pero quien la manda dice que lo leyó.
    const avisos = avisosDePlantilla(fila.cuerpo, ejemplosDe(fila.ejemplos));
    const marcado = !!cuerpo && typeof cuerpo === 'object' && (cuerpo as Record<string, unknown>).avisoRevisado === true;
    if (avisos.length > 0 && !marcado) {
      throw new ErrorValidacion(avisoPlantillaSinMarcar(avisos), [{ campo: 'avisoRevisado', mensaje: `Marca «${TEXTO_AVISO_REVISADO}».` }]);
    }

    let respuesta: RespuestaMeta;
    try {
      respuesta = await this.meta.crear({
        nombre: fila.nombre,
        categoria: fila.categoria,
        idioma: fila.idioma,
        cuerpo: fila.cuerpo,
        ejemplos: ejemplosDe(fila.ejemplos),
      });
    } catch (error) {
      return negarse('plantilla_meta_fallo', `Meta no recibió la plantilla y sigue en borrador. ${(error as Error).message}`.slice(0, 300));
    }

    const nuevoEstado = estadoDesdeMeta(respuesta.status);
    await this.db.query(
      `UPDATE plantillas_whatsapp
       SET estado = $3, estado_meta = $4, meta_id = $5, categoria_meta = $6, enviada_en = now(), enviada_por = $7,
           sincronizada_en = now(), actualizado_en = now()
       WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, nuevoEstado, respuesta.status ?? null, respuesta.id, categoriaDesdeMeta(respuesta.category), contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantilla_enviada_a_meta',
      recurso: 'plantilla_whatsapp',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: fila.estado },
      despues: {
        estado: nuevoEstado,
        metaId: respuesta.id,
        categoria: fila.categoria,
        categoriaMeta: respuesta.category ?? null,
        // los avisos que había y que se marcaron como revisados (sin el texto).
        avisos: { total: avisos.length, porTipo: conteoDeAvisos(avisos), reglas: avisos.map(claveAviso), revisados: avisos.length > 0 },
      },
    });
    return this.una(cuentaId, id);
  }

  /** Lee de Meta el estado de las plantillas ya enviadas. Apagado: no llama a Meta. */
  async sincronizar(contexto: Contexto): Promise<ResultadoSincronizacionPlantillas> {
    const cuentaId = exigirCuenta(contexto);
    const estado = this.estadoMeta();
    if (!estado.encendido || !estado.configurado || !this.meta) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'plantillas_sincronizar_negado',
        recurso: 'plantilla_whatsapp',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        despues: { motivo: estado.motivo },
      });
      throw new ErrorReglaNegocio(estado.motivo ?? META_SIN_CONFIGURAR);
    }
    const enviadas = await this.db.query<{ id: string; meta_id: string; estado: EstadoPlantilla; categoria_meta: string | null }>(
      `SELECT id, meta_id, estado, categoria_meta FROM plantillas_whatsapp
       WHERE cuenta_id = $1 AND meta_id IS NOT NULL ORDER BY enviada_en, id`,
      [cuentaId],
    );
    const resultado: ResultadoSincronizacionPlantillas = { revisadas: 0, cambiadas: 0, fallidas: 0 };
    for (const fila of enviadas.rows) {
      resultado.revisadas += 1;
      try {
        const respuesta = await this.meta.consultar(fila.meta_id);
        const nuevo = estadoDesdeMeta(respuesta.status);
        const categoria = categoriaDesdeMeta(respuesta.category) ?? fila.categoria_meta;
        if (nuevo !== fila.estado || categoria !== fila.categoria_meta) resultado.cambiadas += 1;
        await this.db.query(
          `UPDATE plantillas_whatsapp SET estado = $2, estado_meta = $3, categoria_meta = $4, sincronizada_en = now(), actualizado_en = now()
           WHERE id = $1`,
          [fila.id, nuevo, respuesta.status ?? null, categoria],
        );
      } catch {
        resultado.fallidas += 1;
      }
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantillas_sincronizadas',
      recurso: 'plantilla_whatsapp',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { ...resultado },
    });
    return resultado;
  }

  /**
   * (fase 2 del marco): trae al CRM las plantillas que la WABA ya tiene,
   * leídas de la bandeja de WhatsApp de Chatwoot (`CRM_ENVIO_CAMPANAS_BANDEJA`).
   *
   * - **Solo lectura hacia fuera**: un `GET` a Chatwoot; nada a Meta, nada se
   *   envía, y no toca el interruptor del envío (`CRM_ENVIO_CAMPANAS`).
   * - **Idempotente**: una copia por id de Meta (índice de la 050) y una fila por nombre
   *   e idioma (033); repetirla no duplica, y lo que no cambió no se reescribe
   *   (solo `sincronizada_en`, la hora en que se vio).
   * - **Inactiva** (`activa = false`) la que la bandeja ya no trae aprobada o ya
   *   no trae, solo entre las de esta bandeja (o las del CRM que nunca se
   *   leyeron de una). Una lista vacía, o sin ninguna válida, no inactiva
   *   nada: se rechaza. Una que está pero no se pudo guardar no cuenta como
   *   ausente (A-T34).
   * - Una plantilla del CRM en borrador con el mismo nombre e idioma no se
   *   pisa: se informa como conflicto.
   * - Todo en una transacción con candado por cuenta: dos lecturas a la vez no
   *   se cruzan.
   */
  async importarDeBandeja(contexto: Contexto, cuerpo?: unknown): Promise<ResultadoImportacionPlantillas> {
    const cuentaId = exigirCuenta(contexto);
    // `{ bandeja }` elige cuál leer, entre las configuradas; sin ella, la de campañas (como antes).
    const pedidaCruda = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>).bandeja : undefined;
    const pedida =
      typeof pedidaCruda === 'number' ? String(pedidaCruda) : typeof pedidaCruda === 'string' && pedidaCruda.trim() ? pedidaCruda.trim() : undefined;
    const negarse = async (accion: string, motivo: string): Promise<never> => {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion,
        recurso: 'plantilla_whatsapp',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        despues: { motivo },
      });
      throw new ErrorReglaNegocio(motivo);
    };
    if (!this.lector) return negarse('plantillas_bandeja_sin_configurar', faltaParaLeerPlantillas(this.entorno) ?? LECTOR_SIN_CONFIGURAR);
    const permitidas = this.lector.bandejas?.length ? this.lector.bandejas : [this.lector.bandeja];
    if (pedida !== undefined && !permitidas.includes(pedida)) {
      return negarse('plantillas_bandeja_no_permitida', bandejaNoPermitida(pedida, permitidas));
    }

    let lectura: Awaited<ReturnType<LectorPlantillasBandeja['leer']>>;
    try {
      lectura = pedida === undefined ? await this.lector.leer() : await this.lector.leer(pedida);
    } catch (error) {
      return negarse('plantillas_bandeja_fallo_lectura', `${(error as Error).message} No se cambió nada.`.slice(0, 400));
    }
    if (lectura.plantillas.length === 0) return negarse('plantillas_bandeja_vacia', BANDEJA_SIN_PLANTILLAS);

    const ahora = new Date();
    const detalle: PlantillaImportada[] = [];
    const validas: PlantillaDeBandeja[] = [];
    const vistosId = new Set<string>();
    const vistosNombre = new Set<string>();
    // A-T34 (auditoría): los ids de TODAS las leídas, válidas u omitidas. Una que está en la bandeja
    // pero no se pudo guardar (formato) no se da por ausente: no se inactiva con un motivo falso.
    const idsLeidos = new Set<string>();
    for (const crudo of lectura.plantillas) {
      const leida = plantillaDesdeBandeja(crudo);
      if (leida.ok) idsLeidos.add(leida.plantilla.metaId);
      else if (leida.metaId) idsLeidos.add(leida.metaId);
      if (!leida.ok) {
        detalle.push({ nombre: leida.nombre, idioma: leida.idioma, metaId: leida.metaId, accion: 'omitida', estado: null, activa: null, motivo: leida.motivo, bloqueosCampana: [] });
        continue;
      }
      const p = leida.plantilla;
      const clave = `${p.nombre}\u0000${p.idioma}`;
      if (vistosId.has(p.metaId) || vistosNombre.has(clave)) {
        detalle.push({ nombre: p.nombre, idioma: p.idioma, metaId: p.metaId, accion: 'omitida', estado: null, activa: null, motivo: 'Repetida en la lista de la línea: se usó la primera.', bloqueosCampana: [] });
        continue;
      }
      vistosId.add(p.metaId);
      vistosNombre.add(clave);
      validas.push(p);
    }
    // A-T34: si ninguna se pudo leer, no se cambia nada (ni se inactiva ninguna).
    if (validas.length === 0) {
      const motivos = [...new Set(detalle.map(d => d.motivo).filter((m): m is string => !!m))].slice(0, 3).join(' ');
      return negarse('plantillas_bandeja_sin_validas', `${BANDEJA_SIN_VALIDAS} Motivos: ${motivos}`.slice(0, 400));
    }

    try {
      await this.db.transaccion(async cliente => {
        const consultar = async <T>(texto: string, parametros: unknown[]): Promise<T[]> =>
          ((await cliente.query(texto, parametros)) as unknown as { rows: T[] }).rows;
        await consultar(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`plantillas_bandeja:${cuentaId}`]);
        const existentes = await consultar<{
          id: string;
          nombre: string;
          idioma: string;
          meta_id: string | null;
          origen: OrigenPlantilla;
          activa: boolean;
          bandeja_origen: string | null;
        }>(
          `SELECT id, nombre, idioma, meta_id, origen, activa, bandeja_origen FROM plantillas_whatsapp WHERE cuenta_id = $1 ORDER BY creada_en, id FOR UPDATE`,
          [cuentaId],
        );

        for (const p of validas) {
          const activa = p.estado === 'aprobada';
          // cada WABA tiene sus plantillas; la misma por nombre en dos bandejas (el mismo nombre en dos líneas)
          // son dos filas. Por nombre solo se reconoce la de esta bandeja o una del CRM que nunca se leyó de ninguna.
          const deEstaBandeja = (e: { bandeja_origen: string | null }) => e.bandeja_origen === null || e.bandeja_origen === lectura.bandeja;
          const porId = existentes.find(e => e.meta_id === p.metaId);
          const porNombre = existentes.find(e => e.nombre === p.nombre && e.idioma === p.idioma && deEstaBandeja(e));
          const base = { nombre: p.nombre, idioma: p.idioma, metaId: p.metaId };
          const conflicto = (motivo: string) => detalle.push({ ...base, accion: 'conflicto', estado: null, activa: null, motivo, bloqueosCampana: [] });
          if (porId && !deEstaBandeja(porId)) {
            conflicto(`Esta plantilla ya está en el CRM, leída de la línea ${porId.bandeja_origen}: dos líneas no comparten la misma cuenta de WhatsApp. No se cambia.`);
            continue;
          }
          if (porId && porNombre && porId.id !== porNombre.id) {
            conflicto('Hay dos filas en el CRM para esta plantilla (una por id de Meta y otra por nombre e idioma): no se toca ninguna.');
            continue;
          }
          const objetivo = porId ?? porNombre;
          if (objetivo && objetivo.origen === 'crm' && objetivo.meta_id === null) {
            conflicto('Hay una plantilla del CRM en borrador con el mismo nombre e idioma: no se pisa. Renombra el borrador y vuelve a leer.');
            continue;
          }
          if (objetivo && objetivo.origen === 'crm' && objetivo.meta_id !== p.metaId) {
            conflicto(`La plantilla del CRM con este nombre e idioma apunta a otro id de Meta (${objetivo.meta_id}): no se pisa.`);
            continue;
          }
          const bloqueosCampana = bloqueosDeCampana(p, activa, ahora);
          // lo sensible no bloquea; es lo que verá como aviso quien apruebe una campaña con ella.
          const avisosCampana = avisosDeCampana(p);
          const ejemplos = JSON.stringify(p.ejemplos);
          const componentes = JSON.stringify(p.componentes);

          if (!objetivo) {
            await consultar(
              `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, categoria_meta, idioma, cuerpo, ejemplos, estado, estado_meta,
                 meta_id, origen, componentes, activa, inactiva_desde, bandeja_origen, sincronizada_en, actualizado_en)
               VALUES ($1, $2, $3, $4, $4, $5, $6, $7::jsonb, $8, $9, $10, 'meta', $11::jsonb, $12, $13, $14, $15, $15)`,
              [randomUUID(), cuentaId, p.nombre, p.categoria, p.idioma, p.cuerpo, ejemplos, p.estado, p.estadoMeta, p.metaId, componentes, activa, activa ? null : ahora, lectura.bandeja, ahora],
            );
            detalle.push({ ...base, accion: 'creada', estado: p.estado, activa, motivo: null, bloqueosCampana, avisosCampana });
            continue;
          }

          // Solo se reescribe lo que cambió (IS DISTINCT FROM compara jsonb por su valor, no por el orden de las claves).
          const cambiadas =
            objetivo.origen === 'meta'
              ? await consultar(
                  `UPDATE plantillas_whatsapp
                   SET meta_id = $3, categoria = $4, categoria_meta = $4, cuerpo = $5, ejemplos = $6::jsonb, componentes = $7::jsonb,
                       estado = $8, estado_meta = $9, activa = $10, inactiva_desde = CASE WHEN $10 THEN NULL ELSE coalesce(inactiva_desde, $11) END,
                       bandeja_origen = $12, sincronizada_en = $11, actualizado_en = $11
                   WHERE id = $1 AND cuenta_id = $2
                     AND (meta_id, categoria, categoria_meta, cuerpo, ejemplos, componentes, estado, estado_meta, activa, bandeja_origen)
                         IS DISTINCT FROM ($3::varchar, $4::varchar, $4::varchar, $5::varchar, $6::jsonb, $7::jsonb, $8::varchar, $9::varchar, $10::boolean, $12::varchar)
                   RETURNING id`,
                  [objetivo.id, cuentaId, p.metaId, p.categoria, p.cuerpo, ejemplos, componentes, p.estado, p.estadoMeta, activa, ahora, lectura.bandeja],
                )
              : // Del CRM y ya en Meta con este id: solo lo que dice Meta; el cuerpo y la categoría pedida son del CRM.
                await consultar(
                  `UPDATE plantillas_whatsapp
                   SET categoria_meta = $3, componentes = $4::jsonb, estado = $5, estado_meta = $6, activa = $7,
                       inactiva_desde = CASE WHEN $7 THEN NULL ELSE coalesce(inactiva_desde, $8) END,
                       bandeja_origen = $9, sincronizada_en = $8, actualizado_en = $8
                   WHERE id = $1 AND cuenta_id = $2
                     AND (categoria_meta, componentes, estado, estado_meta, activa, bandeja_origen)
                         IS DISTINCT FROM ($3::varchar, $4::jsonb, $5::varchar, $6::varchar, $7::boolean, $9::varchar)
                   RETURNING id`,
                  [objetivo.id, cuentaId, p.categoria, componentes, p.estado, p.estadoMeta, activa, ahora, lectura.bandeja],
                );
          if (cambiadas.length === 0) {
            await consultar(`UPDATE plantillas_whatsapp SET sincronizada_en = $3 WHERE id = $1 AND cuenta_id = $2`, [objetivo.id, cuentaId, ahora]);
          }
          const accion = cambiadas.length === 0 ? 'sin_cambios' : objetivo.activa && !activa ? 'inactivada' : 'actualizada';
          detalle.push({ ...base, accion, estado: p.estado, activa, motivo: null, bloqueosCampana, avisosCampana });
        }

        // Las que el CRM tenía de Meta y la bandeja ya no trae: inactivas (Meta ya no las tiene, o no aprobadas).
        const ausentes = await consultar<{ nombre: string; idioma: string; meta_id: string; estado: EstadoPlantilla }>(
          `UPDATE plantillas_whatsapp SET activa = false, inactiva_desde = $3, actualizado_en = $3
           WHERE cuenta_id = $1 AND meta_id IS NOT NULL AND activa AND NOT (meta_id = ANY (string_to_array($2, ',')))
             AND (bandeja_origen = $4 OR (bandeja_origen IS NULL AND $5::boolean))
           RETURNING nombre, idioma, meta_id, estado`,
          // A-T34: solo las de esta bandeja (o las del CRM que nunca se leyeron de una).: estas últimas solo si el CRM
          // lee una sola bandeja; con varias (otra WABA), que falte en esta no dice que Meta ya no la tenga.
          [cuentaId, [...idsLeidos].join(','), ahora, lectura.bandeja, permitidas.length === 1],
        );
        for (const fila of ausentes) {
          detalle.push({
            nombre: fila.nombre,
            idioma: fila.idioma,
            metaId: fila.meta_id,
            accion: 'inactivada',
            estado: fila.estado,
            activa: false,
            motivo: 'La línea ya no la trae.',
            bloqueosCampana: ['La última lectura de la línea ya no la trae.'],
          });
        }
      });
    } catch (error) {
      if (ES_VIOLACION_UNICA(error)) {
        throw new ErrorConflicto('Otra persona creó o cambió una plantilla mientras leíamos la línea. No se cambió nada: vuelve a intentarlo.');
      }
      throw error;
    }

    const contar = (accion: PlantillaImportada['accion']) => detalle.filter(d => d.accion === accion).length;
    const resultado: ResultadoImportacionPlantillas = {
      bandeja: lectura.bandeja,
      leidas: lectura.plantillas.length,
      creadas: contar('creada'),
      actualizadas: contar('actualizada'),
      sinCambios: contar('sin_cambios'),
      inactivadas: contar('inactivada'),
      conflictos: contar('conflicto'),
      omitidas: contar('omitida'),
      intentoSincronizacionChatwoot: lectura.intentoSincronizacion,
      detalle,
    };
    const { detalle: _detalle, ...resumen } = resultado;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantillas_importadas_bandeja',
      recurso: 'plantilla_whatsapp',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { ...resumen, plantillas: detalle.map(d => ({ nombre: d.nombre, idioma: d.idioma, metaId: d.metaId, accion: d.accion, estado: d.estado, activa: d.activa })) },
    });
    return resultado;
  }

  /**
   * Vuelta atrás de: borra las plantillas leídas de la bandeja
   * (`origen = 'meta'`) que ninguna campaña usa. Las del CRM no se tocan. Se
   * pueden volver a leer cuando se quiera: la fuente es Meta.
   */
  async retirarImportadas(contexto: Contexto): Promise<ResultadoRetiroPlantillas> {
    const cuentaId = exigirCuenta(contexto);
    const resultado = await this.db.transaccion(async cliente => {
      const consultar = async <T>(texto: string, parametros: unknown[]): Promise<T[]> =>
        ((await cliente.query(texto, parametros)) as unknown as { rows: T[] }).rows;
      await consultar(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`plantillas_bandeja:${cuentaId}`]);
      const enUso = await consultar<{ n: number }>(
        `SELECT count(*)::int AS n FROM plantillas_whatsapp t
         WHERE t.cuenta_id = $1 AND t.origen = 'meta' AND EXISTS (SELECT 1 FROM campanas c WHERE c.plantilla_id = t.id)`,
        [cuentaId],
      );
      const borradas = await consultar<{ nombre: string; idioma: string; meta_id: string }>(
        `DELETE FROM plantillas_whatsapp t
         WHERE t.cuenta_id = $1 AND t.origen = 'meta' AND NOT EXISTS (SELECT 1 FROM campanas c WHERE c.plantilla_id = t.id)
         RETURNING t.nombre, t.idioma, t.meta_id`,
        [cuentaId],
      );
      return { borradas, enUso: enUso[0]?.n ?? 0 };
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'plantillas_importadas_retiradas',
      recurso: 'plantilla_whatsapp',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { retiradas: resultado.borradas.length, enUso: resultado.enUso, plantillas: resultado.borradas },
    });
    return { retiradas: resultado.borradas.length, enUso: resultado.enUso };
  }

  private async una(cuentaId: string, id: string): Promise<PlantillaWhatsappVista> {
    const filas = await this.db.query<FilaPlantilla>(
      `SELECT t.id, t.nombre, t.categoria, t.categoria_meta, t.idioma, t.cuerpo, t.ejemplos, t.descripcion, t.estado,
              t.estado_meta, t.motivo_meta, t.meta_id, t.enviada_en, t.sincronizada_en, t.creada_en,
              t.origen, t.activa, t.componentes, t.bandeja_origen, u.nombre_completo AS autor
       FROM plantillas_whatsapp t LEFT JOIN usuarios u ON u.id = t.creada_por
       WHERE t.id = $1 AND t.cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = filas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa plantilla.');
    return vista(fila);
  }

  private async fila(cuentaId: string, id: string): Promise<FilaPlantilla> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa plantilla.');
    const filas = await this.db.query<FilaPlantilla>(
      `SELECT id, nombre, categoria, categoria_meta, idioma, cuerpo, ejemplos, descripcion, estado, estado_meta, motivo_meta,
              meta_id, enviada_en, sincronizada_en, creada_en, origen, activa, componentes, bandeja_origen, NULL AS autor
       FROM plantillas_whatsapp WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = filas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa plantilla.');
    return fila;
  }
}

/** Lee y valida el cuerpo de `crear`. La categoría es obligatoria. */
export function leerPlantilla(cuerpo: unknown, ahora: Date = new Date()): {
  nombre: string;
  categoria: CategoriaPlantilla;
  idioma: string;
  cuerpo: string;
  ejemplos: string[];
  descripcion: string | null;
} {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  const origen = cuerpo as Record<string, unknown>;
  const detalles: { campo: string; mensaje: string }[] = [];
  const nombre = typeof origen.nombre === 'string' ? origen.nombre.trim() : '';
  const categoria = typeof origen.categoria === 'string' ? origen.categoria.trim().toLowerCase() : '';
  const idioma = typeof origen.idioma === 'string' ? origen.idioma.trim() : '';
  const texto = typeof origen.cuerpo === 'string' ? origen.cuerpo.trim() : '';
  const descripcion = typeof origen.descripcion === 'string' && origen.descripcion.trim() ? origen.descripcion.trim() : null;

  if (!FORMATO_NOMBRE_PLANTILLA.test(nombre)) {
    detalles.push({ campo: 'nombre', mensaje: 'Solo minúsculas, números y guion bajo (formato de Meta), hasta 512.' });
  } else if (nombre.startsWith(PREFIJO_EJEMPLO)) {
    detalles.push({ campo: 'nombre', mensaje: `«${PREFIJO_EJEMPLO}» está reservado para los datos de ejemplo.` });
  }
  if (!(CATEGORIAS_PLANTILLA as readonly string[]).includes(categoria)) {
    detalles.push({ campo: 'categoria', mensaje: 'Elige la categoría: marketing, utilidad o autenticación. Es obligatoria.' });
  }
  if (!ES_IDIOMA.test(idioma)) detalles.push({ campo: 'idioma', mensaje: 'Un código de idioma de Meta, p. ej. es o es_CO.' });
  if (!texto || texto.length > LARGO_CUERPO_PLANTILLA) {
    detalles.push({ campo: 'cuerpo', mensaje: `Entre 1 y ${LARGO_CUERPO_PLANTILLA} caracteres.` });
  } else {
    // precios, montos y ofertas sí; lo sensible no impide crearla (es un aviso, `avisos` en la vista).
    // R3 F-CW-CAMP (F-18): «este viernes 25» tiene que ser viernes.
    const fechas = fechasIncoherentes(texto, ahora);
    if (fechas.length > 0) detalles.push({ campo: 'cuerpo', mensaje: textoFechasIncoherentes(fechas) });
  }
  const variables = variablesDelCuerpo(texto);
  if (variables.some(n => Number.isNaN(n)) || !variablesEnOrden(variables)) {
    detalles.push({ campo: 'cuerpo', mensaje: 'Las variables van numeradas en orden: {{1}}, {{2}}…' });
  }
  const ejemplos = Array.isArray(origen.ejemplos) ? origen.ejemplos : [];
  if (
    ejemplos.length !== variables.length ||
    ejemplos.some(x => typeof x !== 'string' || !x.trim() || x.length > 200 || /\{\{|\}\}/.test(x))
  ) {
    detalles.push({ campo: 'ejemplos', mensaje: 'Un ejemplo por variable, en orden, sin llaves.' });
  }
  if (descripcion && descripcion.length > 300) detalles.push({ campo: 'descripcion', mensaje: 'Hasta 300 caracteres.' });
  if (descripcion?.includes(MARCA_EJEMPLO)) {
    detalles.push({ campo: 'descripcion', mensaje: `«${MARCA_EJEMPLO}» está reservado para los datos de ejemplo.` });
  }
  if (detalles.length > 0) throw new ErrorValidacion('Revisa la plantilla.', detalles);
  return {
    nombre,
    categoria: categoria as CategoriaPlantilla,
    idioma,
    cuerpo: texto,
    ejemplos: (ejemplos as string[]).map(x => x.trim()),
    descripcion,
  };
}

function ejemplosDe(valor: unknown): string[] {
  const lista = typeof valor === 'string' ? JSON.parse(valor) : valor;
  return Array.isArray(lista) ? lista.filter((x): x is string => typeof x === 'string') : [];
}

function esEjemplo(fila: { nombre: string; descripcion: string | null }): boolean {
  return fila.nombre.startsWith(PREFIJO_EJEMPLO) || (fila.descripcion ?? '').includes(MARCA_EJEMPLO);
}

function iso(valor: Date | string | null): string | null {
  return valor ? new Date(valor).toISOString() : null;
}

function vista(fila: FilaPlantilla): PlantillaWhatsappVista {
  return {
    id: fila.id,
    nombre: fila.nombre,
    categoria: fila.categoria,
    categoriaMeta: fila.categoria_meta && fila.categoria_meta !== fila.categoria ? fila.categoria_meta : null,
    idioma: fila.idioma,
    cuerpo: fila.cuerpo,
    ejemplos: ejemplosDe(fila.ejemplos),
    descripcion: fila.descripcion,
    estado: fila.estado,
    estadoMeta: fila.estado_meta,
    motivoMeta: fila.motivo_meta,
    metaId: fila.meta_id,
    enviadaEn: iso(fila.enviada_en),
    sincronizadaEn: iso(fila.sincronizada_en),
    creadaPor: fila.autor,
    creadaEn: iso(fila.creada_en)!,
    esEjemplo: esEjemplo(fila),
    origen: fila.origen,
    activa: fila.activa,
    componentes: componentesDe(fila.componentes),
    bandejaOrigen: fila.bandeja_origen ?? null,
    // lo sensible del cuerpo y de los ejemplos, para mirarlo antes de mandarla a Meta o de usarla.
    avisos: avisosDePlantilla(fila.cuerpo, ejemplosDe(fila.ejemplos)),
  };
}

function componentesDe(valor: unknown): ComponentePlantillaMeta[] | null {
  const lista = typeof valor === 'string' ? JSON.parse(valor) : valor;
  return Array.isArray(lista) ? (lista as ComponentePlantillaMeta[]) : null;
}
