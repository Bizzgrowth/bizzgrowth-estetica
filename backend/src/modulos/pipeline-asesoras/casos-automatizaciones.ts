import { ZONA_HORARIA } from '../../nucleo/zona';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CLAVES_INTERRUPTOR_AUTOMATIZACION,
  HISTORIAL_MAX,
  estadoMetaEnPalabras,
  PERMISO_PIPELINE,
  TEXTO_COLOCACION_AUTOMATICA,
  TEXTO_INTERRUPTOR_AUTOMATIZACION,
  VARIABLE_INTERRUPTOR_AUTOMATIZACION,
  instanteEnPalabras,
  motivoAutomaticoEnPalabras,
  proximaCorrida,
  validarEntradaDisparador,
  type AlcanceReglaVista,
  type DisparadorValidado,
  type ClaveInterruptorAutomatizacion,
  type CampanasParaReglasVista,
  type CodigoPermiso,
  type ColocacionEtapaVista,
  type EntradaLeadsVista,
  type EstadoPlantilla,
  type EventoHistorialVista,
  type HistorialAutomatizacionesVista,
  type InterruptorAutomatizacionVista,
  type NivelLead,
  type SimulacionReglaVista,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirVisible } from '../../nucleo/ambito-propios';
import { puedeEfectivo } from '../../nucleo/guardia';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { estadoEnvioDesdeEntorno } from '../supervision/envio-campanas';
import { pasosGuardados } from './disparadores';
import { estadoInterruptor, fijarDecisionCrm } from './interruptores-automatizacion';
import { conversacionMasReciente, type PersonaPipeline } from './persona-de-conversacion';
import { simularRegla, type EtapasSimulacion, type HechosSimulacion, type NombresSimulacion } from './simular-regla';
import { asesoraDe } from './datos-por-regla';
import { poblacionDeRegla } from './poblacion-reglas';
import { visibleSql } from './visibilidad-equipos';
import { cuerpoObjeto, idDeCampo, idValido } from './validar-pipeline';

/** Lo que se usa de la lectura de Chatwoot: las conversaciones que ya tiene en memoria. */
export type PuertoLecturaAutomatizaciones = Pick<SincronizadorChatwoot, 'estado' | 'todas'>;

const ABIERTA = new Set(['open', 'pending']);

/** Por qué no se puede cambiar un interruptor desde el CRM. */
function motivoNoEditable(clave: ClaveInterruptorAutomatizacion, origen: 'crm' | 'freno' | 'prueba'): string | null {
  if (origen === 'freno') return 'Apagado desde el servidor por seguridad: mientras siga así, no se enciende desde aquí.';
  if (origen === 'prueba') return 'En prueba desde el servidor: calcula dónde iría cada persona, sin moverla.';
  void clave;
  return null;
}

/**
 * Lo que hace que una persona no técnica entienda y maneje sola las automatizaciones del pipeline (migración 180):
 * - encender o apagar las reglas, las acciones al llegar a una etapa y la colocación automática (`pipeline:administrar`,
 *   con auditoría), con la variable del servidor como freno;
 * - la regla de colocación automática de cada etapa, en palabras;
 * - «Probar con una persona»: qué haría una regla sin guardarla ni ejecutar nada;
 * - el historial de una persona («Por qué está aquí»): sus cambios de etapa y lo que le hicieron las reglas y las
 *   acciones de etapa (`pipeline:leer`, como su etapa en la ficha). Sin texto del cliente.
 */
@Injectable()
export class CasosAutomatizaciones {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'descifrar'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly lectura?: PuertoLecturaAutomatizaciones | null,
  ) {}

  /** El entorno que se mira (las pruebas lo cambian). */
  entorno: NodeJS.ProcessEnv = process.env;

  //****  Interruptores  ****//

  async interruptores(contexto: Contexto): Promise<InterruptorAutomatizacionVista[]> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const filas = await this.db.query<{ clave: ClaveInterruptorAutomatizacion; encendido: boolean; cambiado_en: Date | string; nombre: string | null }>(
      `SELECT i.clave, i.encendido, i.cambiado_en, u.nombre_completo AS nombre
       FROM automatizacion_interruptores i LEFT JOIN usuarios u ON u.id = i.cambiado_por
       WHERE i.cuenta_id = $1`,
      [cuentaId],
    );
    // La colocación automática encendida sin pipeline que reciba a los leads nuevos no hace nada: se dice y se dice cómo
    // arreglarlo (en la misma pantalla, «Dónde entran los leads nuevos»).
    const colocacion = estadoInterruptor('pipeline_auto', this.entorno);
    const problemaEntrada = colocacion.encendido || colocacion.origen === 'prueba' ? (await this.vistaEntrada(cuentaId)).problema : null;
    return CLAVES_INTERRUPTOR_AUTOMATIZACION.map(clave => {
      const fila = filas.rows.find(f => f.clave === clave);
      const estado = estadoInterruptor(clave, this.entorno);
      return {
        clave,
        ...TEXTO_INTERRUPTOR_AUTOMATIZACION[clave],
        encendido: estado.encendido,
        editable: estado.editable,
        origen: estado.origen,
        motivo: motivoNoEditable(clave, estado.origen),
        aviso:
          clave === 'pipeline_auto' && problemaEntrada
            ? `Está encendida, pero no coloca a nadie: ${problemaEntrada.charAt(0).toLowerCase()}${problemaEntrada.slice(1)} Elige abajo, en «Dónde entran los leads nuevos», el pipeline y la etapa.`
            : null,
        cambiadoEn: fila ? new Date(fila.cambiado_en).toISOString() : null,
        cambiadoPor: fila?.nombre ?? null,
      };
    });
  }

  /** Encender o apagar desde el CRM. Con el freno del servidor puesto, 409 con el motivo. Queda en la auditoría. */
  async cambiarInterruptor(contexto: Contexto, claveCruda: string, cuerpo: unknown): Promise<InterruptorAutomatizacionVista[]> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    if (!(CLAVES_INTERRUPTOR_AUTOMATIZACION as readonly string[]).includes(claveCruda)) throw new ErrorNoEncontrado('Ese interruptor no existe.');
    const clave = claveCruda as ClaveInterruptorAutomatizacion;
    const encendido = cuerpoObjeto(cuerpo)['encendido'];
    if (typeof encendido !== 'boolean') throw new ErrorValidacion('Di si queda encendido o apagado.', [{ campo: 'encendido', mensaje: 'Sí o no.' }]);
    const estado = estadoInterruptor(clave, this.entorno);
    if (!estado.editable) {
      throw new ErrorValidacion(motivoNoEditable(clave, estado.origen) ?? 'No se puede cambiar desde aquí.', [{ campo: 'encendido', mensaje: VARIABLE_INTERRUPTOR_AUTOMATIZACION[clave] }]);
    }
    await this.db.query(
      `INSERT INTO automatizacion_interruptores (cuenta_id, clave, encendido, cambiado_en, cambiado_por)
       VALUES ($1, $2, $3, now(), $4)
       ON CONFLICT (cuenta_id, clave) DO UPDATE SET encendido = EXCLUDED.encendido, cambiado_en = now(), cambiado_por = EXCLUDED.cambiado_por`,
      [cuentaId, clave, encendido, contexto.actor.id],
    );
    // Encender las reglas cuenta desde ahora: lo que pasó mientras estaban apagadas no las dispara (si no, al encender
    // actuarían a la vez sobre todo lo de antes).
    if (clave === 'disparadores' && encendido && !estado.encendido) {
      await this.db.query(`UPDATE disparadores SET activo_desde = now(), actualizado_en = now() WHERE cuenta_id = $1 AND activo`, [cuentaId]);
    }
    // Al instante en este proceso si es la cuenta del negocio; los demás procesos lo releen solos.
    const negocio = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    if (negocio.rows[0]?.id === cuentaId) fijarDecisionCrm(clave, encendido);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'automatizacion_interruptor_cambiado',
      recurso: 'automatizacion',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { clave, encendido: estado.encendido },
      despues: { clave, encendido },
    });
    return this.interruptores(contexto);
  }

  //****  Cómo coloca a las personas el CRM solo  ****//

  async colocacion(contexto: Contexto, pipelineCrudo: string): Promise<ColocacionEtapaVista[]> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const pipelineId = idValido(pipelineCrudo);
    const r = await this.db.query<{ etapa_id: string; regla: string }>(
      `SELECT a.etapa_id, a.regla FROM pipeline_etapa_auto a JOIN pipelines p ON p.id = a.pipeline_id
       WHERE a.pipeline_id = $1 AND p.cuenta_id = $2`,
      [pipelineId, cuentaId],
    );
    return r.rows.map(f => ({ etapaId: f.etapa_id, regla: f.regla, texto: TEXTO_COLOCACION_AUTOMATICA[f.regla] ?? 'Solo se mueve a mano.' }));
  }

  //****  Dónde entran los leads nuevos  ****//

  /** El pipeline y la etapa donde entran los leads nuevos, por qué no entran a ninguna parte si es el caso, y las opciones. */
  async entradaLeads(contexto: Contexto): Promise<EntradaLeadsVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    return this.vistaEntrada(cuentaId);
  }

  /**
   * `{ pipelineId, etapaId }`: los leads nuevos entran a esa etapa (la regla `general` de `pipeline_etapa_auto`, la que
   * leen `pipeline-estandar.ts` y el motor automático). Solo un pipeline puede tener colocación automática: los demás
   * pierden la suya (sus reglas quedan en la auditoría para poder rehacerlas; nadie cambia de etapa por esto). Una etapa
   * que la colocación automática ya usa para otra cosa no se elige (409). Todo en una transacción y auditado.
   */
  async fijarEntradaLeads(contexto: Contexto, cuerpo: unknown): Promise<EntradaLeadsVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const c = cuerpoObjeto(cuerpo);
    const pipelineId = idDeCampo(c['pipelineId'], 'pipelineId', 'Elige el pipeline.');
    const etapaId = idDeCampo(c['etapaId'], 'etapaId', 'Elige la etapa.');
    const antes = await this.vistaEntrada(cuentaId);
    const resultado = await this.db.transaccion(async cliente => {
      // Nadie cambia las reglas de colocación de la cuenta mientras tanto.
      await cliente.query(`SELECT id FROM pipelines WHERE cuenta_id = $1 FOR UPDATE`, [cuentaId]);
      const p = await cliente.query<{ nombre: string; activo: boolean; tipo_persona: string }>(
        `SELECT nombre, activo, tipo_persona FROM pipelines WHERE id = $1 AND cuenta_id = $2`,
        [pipelineId, cuentaId],
      );
      const pipeline = p.rows[0];
      if (!pipeline) throw new ErrorNoEncontrado('Ese pipeline no existe.');
      if (!pipeline.activo || pipeline.tipo_persona !== 'lead') {
        throw new ErrorValidacion('Los leads nuevos solo pueden entrar a un pipeline activo de leads.', [{ campo: 'pipelineId', mensaje: 'Pipeline activo de leads.' }]);
      }
      const e = await cliente.query<{ nombre: string }>(`SELECT nombre FROM pipeline_etapas WHERE id = $1 AND pipeline_id = $2`, [etapaId, pipelineId]);
      const etapa = e.rows[0];
      if (!etapa) throw new ErrorValidacion('Esa etapa no es de ese pipeline.', [{ campo: 'etapaId', mensaje: 'Una etapa del pipeline elegido.' }]);
      const suya = await cliente.query<{ regla: string }>(`SELECT regla FROM pipeline_etapa_auto WHERE etapa_id = $1`, [etapaId]);
      const regla = suya.rows[0]?.regla;
      if (regla && !['general', 'manual', 'manual_sin_salida'].includes(regla)) {
        throw new ErrorConflicto(
          `La colocación automática ya usa «${etapa.nombre}» para otra cosa (${(TEXTO_COLOCACION_AUTOMATICA[regla] ?? '').replace(/\.$/, '').toLowerCase()}). Elige otra etapa.`,
          [{ campo: 'etapaId', mensaje: 'Ya tiene otra regla automática.' }],
        );
      }
      const quitadas = await cliente.query<{ pipeline_id: string; nombre: string; etapa_id: string; regla: string }>(
        `DELETE FROM pipeline_etapa_auto a USING pipelines p
         WHERE p.id = a.pipeline_id AND p.cuenta_id = $1 AND a.pipeline_id <> $2
         RETURNING a.pipeline_id, p.nombre, a.etapa_id, a.regla`,
        [cuentaId, pipelineId],
      );
      await cliente.query(`DELETE FROM pipeline_etapa_auto WHERE pipeline_id = $1 AND regla = 'general' AND etapa_id <> $2`, [pipelineId, etapaId]);
      await cliente.query(
        `INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1, $2, 'general')
         ON CONFLICT (etapa_id) DO UPDATE SET regla = 'general', actualizado_en = now()`,
        [etapaId, pipelineId],
      );
      return { pipeline, etapa, quitadas: quitadas.rows };
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'pipeline_entrada_leads_cambiada',
      recurso: 'pipeline',
      recursoId: pipelineId,
      solicitudId: contexto.solicitudId,
      antes: {
        pipelineId: antes.actual?.pipelineId ?? null,
        pipelineNombre: antes.actual?.pipelineNombre ?? null,
        etapaId: antes.actual?.etapaId ?? null,
        etapaNombre: antes.actual?.etapaNombre ?? null,
        // Las reglas automáticas que se quitaron a otros pipelines, para poder rehacerlas.
        reglasQuitadas: resultado.quitadas.map(f => ({ pipelineId: f.pipeline_id, pipelineNombre: f.nombre, etapaId: f.etapa_id, regla: f.regla })),
      },
      despues: { pipelineId, pipelineNombre: resultado.pipeline.nombre, etapaId, etapaNombre: resultado.etapa.nombre },
    });
    return this.vistaEntrada(cuentaId);
  }

  /**
   * Lo mismo que decide `pipelineEstandar` (`pipeline-estandar.ts`): hay entrada si UN solo pipeline activo de leads tiene
   * reglas automáticas y una de ellas es `general`.
   */
  private async vistaEntrada(cuentaId: string): Promise<EntradaLeadsVista> {
    const pipelines = await this.db.query<{ id: string; nombre: string }>(
      `SELECT id, nombre FROM pipelines WHERE cuenta_id = $1 AND activo AND tipo_persona = 'lead' ORDER BY orden, lower(nombre), id`,
      [cuentaId],
    );
    const etapas = await this.db.query<{ id: string; nombre: string; pipeline_id: string }>(
      `SELECT e.id, e.nombre, e.pipeline_id FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
       WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = 'lead' ORDER BY e.orden, e.id`,
      [cuentaId],
    );
    const reglas = await this.db.query<{ pipeline_id: string; etapa_id: string; regla: string }>(
      `SELECT a.pipeline_id, a.etapa_id, a.regla FROM pipeline_etapa_auto a JOIN pipelines p ON p.id = a.pipeline_id
       WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = 'lead'`,
      [cuentaId],
    );
    const conReglas = [...new Set(reglas.rows.map(r => r.pipeline_id))];
    const nombre = (id: string) => pipelines.rows.find(p => p.id === id)?.nombre ?? 'sin nombre';
    const opciones = pipelines.rows.map(p => ({
      id: p.id,
      nombre: p.nombre,
      automatico: conReglas.includes(p.id),
      etapas: etapas.rows.filter(e => e.pipeline_id === p.id).map(e => ({ id: e.id, nombre: e.nombre })),
    }));
    if (conReglas.length === 0) return { actual: null, problema: 'Ningún pipeline recibe a los leads nuevos.', opciones };
    if (conReglas.length > 1) {
      return { actual: null, problema: `Hay ${conReglas.length} pipelines con colocación automática y el CRM no adivina cuál usar.`, opciones };
    }
    const general = reglas.rows.find(r => r.regla === 'general');
    if (!general) return { actual: null, problema: `El pipeline «${nombre(conReglas[0]!)}» no tiene una etapa de entrada para los leads nuevos.`, opciones };
    return {
      actual: {
        pipelineId: general.pipeline_id,
        pipelineNombre: nombre(general.pipeline_id),
        etapaId: general.etapa_id,
        etapaNombre: etapas.rows.find(e => e.id === general.etapa_id)?.nombre ?? 'sin nombre',
      },
      problema: null,
      opciones,
    };
  }

  //****  Mandarle un WhatsApp desde una regla  ****//

  /**
   * Los mensajes automáticos de la cuenta (Campañas, tipo «Mensaje automático»), sin archivar, con su estado en palabras:
   * solo se pueden elegir los aprobados por otra persona con su plantilla aprobada por Meta (`disponible`); los demás se
   * enseñan con lo que les falta. Además, si el envío está encendido en el servidor, si quien mira puede enviar campañas
   * y si puede crear un mensaje automático. Solo nombres y el texto de la plantilla.
   */
  async campanas(contexto: Contexto): Promise<CampanasParaReglasVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const envio = estadoEnvioDesdeEntorno(this.entorno);
    const r = await this.db.query<{
      id: string;
      nombre: string;
      estado: string;
      plantilla: string;
      cuerpo: string | null;
      plantilla_estado: EstadoPlantilla | 'inactiva';
      motivo_meta: string | null;
    }>(
      `SELECT c.id, c.nombre, c.estado, t.nombre AS plantilla, t.cuerpo,
              CASE WHEN t.activa THEN t.estado ELSE 'inactiva' END AS plantilla_estado, t.motivo_meta
       FROM campanas c JOIN plantillas_whatsapp t ON t.id = c.plantilla_id
       WHERE c.cuenta_id = $1 AND c.tipo = 'automatico' AND NOT c.es_demo AND c.archivada_en IS NULL
       ORDER BY c.nombre`,
      [cuentaId],
    );
    return {
      envioActivo: envio.configurado,
      motivo: envio.configurado ? null : (envio.motivo ?? 'El envío de WhatsApp está apagado en el servidor.'),
      puedeEnviar: await puedeEfectivo(this.db, contexto, 'campana:enviar' as CodigoPermiso),
      puedeCrear: await puedeEfectivo(this.db, contexto, 'campana:administrar' as CodigoPermiso),
      campanas: r.rows.map(f => {
        const estadoMeta = estadoMetaEnPalabras(f.plantilla_estado, f.motivo_meta);
        const falta =
          f.estado === 'rechazada'
            ? 'Lo devolvieron al revisarlo: corrígelo en Campañas.'
            : f.estado !== 'aprobada'
              ? 'Falta que otra persona lo apruebe en Campañas.'
              : f.plantilla_estado !== 'aprobada'
                ? `${estadoMeta}.`
                : null;
        return { id: f.id, nombre: f.nombre, plantilla: f.plantilla, cuerpo: f.cuerpo, disponible: falta === null, estadoMeta, falta };
      }),
    };
  }

  //****  Probar con una persona  ****//

  /**
   * `{ regla, persona }`: qué haría la regla (tal como está en el editor, sin guardar) con esa persona hoy. No guarda,
   * no ejecuta y no audita nada: solo lee. La clave de un aviso a otro sistema no hace falta para probar.
   */
  async simular(contexto: Contexto, cuerpo: unknown): Promise<SimulacionReglaVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const c = cuerpoObjeto(cuerpo);
    const persona = personaDeCuerpo(c['persona']);
    const regla = c['regla'] && typeof c['regla'] === 'object' && !Array.isArray(c['regla']) ? { ...(c['regla'] as Record<string, unknown>) } : null;
    if (!regla) throw new ErrorValidacion('Falta la regla.', [{ campo: 'regla', mensaje: 'Vacía.' }]);
    if (typeof regla['nombre'] !== 'string' || !regla['nombre'].trim()) regla['nombre'] = 'Prueba';
    // Para probar no hace falta la clave del aviso.
    const sinClave = (lista: unknown) =>
      Array.isArray(lista) ? lista.map(a => (a && typeof a === 'object' && (a as { tipo?: unknown }).tipo === 'webhook' ? { ...a, secreto: 'x'.repeat(16) } : a)) : lista;
    regla['acciones'] = sinClave(regla['acciones']);
    regla['accionesSiNo'] = sinClave(regla['accionesSiNo']);
    const { valor: datos, detalles } = validarEntradaDisparador(regla);
    if (!datos) throw new ErrorValidacion(detalles[0]?.mensaje ?? 'Revisa la regla.', detalles);

    // Probar enseña el nombre y dónde está la persona: lo mismo que su ficha (leer leads o clientes, y dentro de su ámbito
    // «propios»).
    if (!(await puedeEfectivo(this.db, contexto, (persona.tipo === 'lead' ? 'lead:leer' : 'cliente:leer') as CodigoPermiso))) throw new ErrorProhibido();
    await exigirVisible(this.db, contexto, cuentaId, persona.tipo, persona.id);
    const hechos = await this.hechosDe(cuentaId, persona);
    const ids = new Set<string>([
      ...(datos.etapaCondicionId ? [datos.etapaCondicionId] : []),
      ...[...datos.acciones, ...datos.accionesSiNo].map(a => a.etapaId).filter((e): e is string => e !== null),
      ...datos.condiciones.map(x => x.etapaId).filter((e): e is string => e !== null),
    ]);
    const etapas: Map<string, { nombre: string; tipoPersona: 'lead' | 'cliente' }> = new Map();
    if (ids.size > 0) {
      const r = await this.db.query<{ id: string; nombre: string; tipo_persona: 'lead' | 'cliente' }>(
        `SELECT e.id, e.nombre, p.tipo_persona FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
         WHERE e.id::text = ANY($1::text[]) AND p.cuenta_id = $2`,
        [[...ids], cuentaId],
      );
      for (const f of r.rows) etapas.set(String(f.id).toLowerCase(), { nombre: f.nombre, tipoPersona: f.tipo_persona });
    }
    const { pasos, resumen } = simularRegla(datos, hechos, etapas as EtapasSimulacion, Date.now(), await this.nombresDe(cuentaId, datos));
    const donde = hechos.posicion ? `${hechos.posicion.pipelineNombre} › ${hechos.posicion.etapaNombre}` : 'Sin pipeline';
    return { persona: { nombre: hechos.nombre || 'Sin nombre', donde }, pasos, resumen };
  }

  /** Los nombres de las personas y equipos que usan las acciones (asignar y tareas), para decirlos en palabras. */
  private async nombresDe(cuentaId: string, datos: DisparadorValidado): Promise<NombresSimulacion> {
    const todas = [...datos.acciones, ...datos.accionesSiNo];
    const usuarios = [...new Set(todas.map(a => a.usuarioId).filter((x): x is string => Boolean(x)))];
    const equipos = [...new Set(todas.map(a => a.equipoCrmId).filter((x): x is string => Boolean(x)))];
    const salida = { personas: new Map<string, string>(), equipos: new Map<string, string>() };
    if (usuarios.length > 0) {
      const r = await this.db.query<{ id: string; nombre_completo: string }>(
        `SELECT id, nombre_completo FROM usuarios WHERE cuenta_id = $1 AND id::text = ANY($2::text[])`,
        [cuentaId, usuarios],
      );
      for (const f of r.rows) salida.personas.set(String(f.id).toLowerCase(), f.nombre_completo);
    }
    if (equipos.length > 0) {
      const r = await this.db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM equipos WHERE cuenta_id = $1 AND id::text = ANY($2::text[])`, [cuentaId, equipos]);
      for (const f of r.rows) salida.equipos.set(String(f.id).toLowerCase(), f.nombre);
    }
    return salida;
  }

  //****  Vista previa de una regla de fecha u hora  ****//

  /**
   * `{ regla }`: a cuántas personas tocaría hoy una regla de fecha u hora (tal como está en el editor, sin guardar), con
   * su tope y cuándo es la próxima vez. Cuenta igual que el motor (`poblacionDeRegla`). Solo lee; no devuelve nombres.
   */
  async alcance(contexto: Contexto, cuerpo: unknown): Promise<AlcanceReglaVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.administrar);
    const c = cuerpoObjeto(cuerpo);
    const regla = c['regla'] && typeof c['regla'] === 'object' && !Array.isArray(c['regla']) ? { ...(c['regla'] as Record<string, unknown>) } : null;
    if (!regla) throw new ErrorValidacion('Falta la regla.', [{ campo: 'regla', mensaje: 'Vacía.' }]);
    if (typeof regla['nombre'] !== 'string' || !regla['nombre'].trim()) regla['nombre'] = 'Prueba';
    const sinClave = (lista: unknown) =>
      Array.isArray(lista) ? lista.map(a => (a && typeof a === 'object' && (a as { tipo?: unknown }).tipo === 'webhook' ? { ...a, secreto: 'x'.repeat(16) } : a)) : lista;
    regla['acciones'] = sinClave(regla['acciones']);
    const { valor: datos, detalles } = validarEntradaDisparador(regla);
    if (!datos) throw new ErrorValidacion(detalles[0]?.mensaje ?? 'Revisa la regla.', detalles);
    if (!datos.programada) throw new ErrorValidacion('La vista previa es para las reglas de fecha u hora.', [{ campo: 'condicion', mensaje: 'No es de fecha u hora.' }]);
    const disponible = Boolean(this.lectura?.estado().disponible);
    const { personas, sinChatwoot } = await poblacionDeRegla(this.db, disponible ? this.lectura!.todas() : null, cuentaId, datos.condiciones, datos.combinar);
    const proxima = proximaCorrida(datos.programada, Date.now());
    return {
      cumplen: personas.length,
      leads: personas.filter(p => p.tipo === 'lead').length,
      clientes: personas.filter(p => p.tipo === 'cliente').length,
      tope: datos.programada.tope,
      tocaria: Math.min(personas.length, datos.programada.tope),
      proxima: proxima === null ? null : new Date(proxima).toISOString(),
      proximaTexto: proxima === null ? null : instanteEnPalabras(proxima),
      aviso: sinChatwoot ? 'No pudimos leer Chatwoot para mirar las etiquetas: vuelve a intentarlo en un minuto.' : null,
    };
  }

  /** Su nombre, dónde está, su conversación más reciente (de la lectura del CRM) y, si es lead, su temperatura y canal. */
  private async hechosDe(cuentaId: string, persona: PersonaPipeline): Promise<HechosSimulacion> {
    const datos = await this.datosPersona(cuentaId, persona);
    const asesora = await asesoraDe(this.db, cuentaId, persona);
    const pos = await this.db.query<{ etapa_id: string; etapa: string; pipeline: string; movido_en: Date | string }>(
      `SELECT p.etapa_id, e.nombre AS etapa, pl.nombre AS pipeline, p.movido_en
       FROM pipeline_posiciones p JOIN pipeline_etapas e ON e.id = p.etapa_id JOIN pipelines pl ON pl.id = p.pipeline_id
       WHERE p.cuenta_id = $1 AND p.${persona.tipo === 'lead' ? 'lead_id' : 'cliente_id'} = $2 LIMIT 1`,
      [cuentaId, persona.id],
    );
    const p = pos.rows[0];
    const conversacion = this.conversacionDe(persona, datos.telefonoHash);
    return {
      nombre: datos.nombre,
      tipo: persona.tipo,
      posicion: p ? { etapaId: String(p.etapa_id).toLowerCase(), etapaNombre: p.etapa, pipelineNombre: p.pipeline, movidoEn: new Date(p.movido_en).getTime() } : null,
      conversacion: conversacion
        ? {
            abierta: ABIERTA.has(conversacion.estado),
            etiquetas: conversacion.etiquetas ?? [],
            ultimoEntrante: conversacion.ultimoEntrante ?? null,
            ultimoNegocio: conversacion.ultimoNegocio ?? null,
            anuncio: Boolean(conversacion.anuncio),
          }
        : null,
      lead: persona.tipo === 'lead' ? { nivel: datos.nivel, canal: datos.canal } : null,
      asesora,
      estado: datos.estado,
      trato: datos.trato,
    };
  }

  private conversacionDe(persona: PersonaPipeline, telefonoHash: string | null): ConversacionDerivada | null {
    if (!this.lectura?.estado().disponible) return null;
    return conversacionMasReciente(this.lectura.todas(), persona, telefonoHash);
  }

  private async datosPersona(
    cuentaId: string,
    persona: PersonaPipeline,
  ): Promise<{ nombre: string; telefonoHash: string | null; nivel: NivelLead | null; canal: string | null; estado: string | null; trato: string | null }> {
    if (persona.tipo === 'lead') {
      const r = await this.db.query<{ n: string | null; h: string | null; canal: string | null; nivel: NivelLead | null; estado: string | null }>(
        `SELECT l.nombre_cifrado AS n, l.telefono_hash AS h, l.canal, s.nivel, l.estado FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
         WHERE l.id = $1 AND l.cuenta_id = $2`,
        [persona.id, cuentaId],
      );
      const f = r.rows[0];
      if (!f) throw new ErrorNoEncontrado('No encontramos a esa persona.');
      return { nombre: this.descifrar(f.n), telefonoHash: f.h, nivel: f.nivel, canal: f.canal, estado: f.estado, trato: null };
    }
    const r = await this.db.query<{ n: string | null; a: string | null; h: string | null; estado: string | null; trato: string | null }>(
      `SELECT nombres_cifrado AS n, primer_apellido_cifrado AS a, telefono_hash AS h, estado, modo_comunicacion AS trato FROM clientes WHERE id = $1 AND cuenta_id = $2`,
      [persona.id, cuentaId],
    );
    const f = r.rows[0];
    if (!f) throw new ErrorNoEncontrado('No encontramos a esa persona.');
    return { nombre: [this.descifrar(f.n), this.descifrar(f.a)].filter(Boolean).join(' '), telefonoHash: f.h, nivel: null, canal: null, estado: f.estado, trato: f.trato };
  }

  //****  Historial: por qué está aquí  ****//

  async historial(contexto: Contexto, tipoCrudo: unknown, idCrudo: unknown): Promise<HistorialAutomatizacionesVista> {
    const cuentaId = await this.exigir(contexto, PERMISO_PIPELINE.leer);
    const persona = personaDeCuerpo({ tipo: tipoCrudo, id: idCrudo });
    // Como su etapa en la ficha: además del Pipeline, leer leads o clientes, y dentro de su ámbito («propios»).
    if (!(await puedeEfectivo(this.db, contexto, (persona.tipo === 'lead' ? 'lead:leer' : 'cliente:leer') as CodigoPermiso))) throw new ErrorProhibido();
    await exigirVisible(this.db, contexto, cuentaId, persona.tipo, persona.id);
    const datos = await this.datosPersona(cuentaId, persona);
    const columna = persona.tipo === 'lead' ? 'lead_id' : 'cliente_id';
    const eventos: EventoHistorialVista[] = [];
    // Quien no administra el pipeline ve solo lo de los pipelines de sus equipos (la misma regla que el tablero y la
    // ficha): si la persona está en un pipeline de otro equipo, su historial no se enseña.
    const administra = await puedeEfectivo(this.db, contexto, PERMISO_PIPELINE.administrar);
    if (!administra) {
      const otro = await this.db.query(
        `SELECT 1 FROM pipeline_posiciones p JOIN pipelines pl ON pl.id = p.pipeline_id
         WHERE p.cuenta_id = $1 AND p.${columna} = $2 AND NOT ${visibleSql('pl', '$3')}`,
        [cuentaId, persona.id, contexto.actor.id],
      );
      if (otro.rows.length > 0) return { persona, eventos: [] };
    }

    const movs = await this.db.query<{
      etapa_origen_nombre: string | null;
      etapa_destino_nombre: string;
      origen: string;
      tipo: string | null;
      pipeline: string | null;
      regla_auto: string | null;
      disparador_nombre: string | null;
      regla_etiqueta: string | null;
      quien: string | null;
      movido_en: Date | string;
    }>(
      `SELECT m.etapa_origen_nombre, m.etapa_destino_nombre, m.origen, m.tipo, pl.nombre AS pipeline, m.regla_auto,
         m.disparador_nombre, m.regla_etiqueta, u.nombre_completo AS quien, m.movido_en
       FROM pipeline_movimientos m
       LEFT JOIN pipelines pl ON pl.id = m.pipeline_id
       LEFT JOIN usuarios u ON u.id = m.movido_por
       WHERE m.cuenta_id = $1 AND m.${columna} = $2 AND ($4::boolean OR ${visibleSql('pl', '$5')})
       ORDER BY m.movido_en DESC LIMIT $3`,
      [cuentaId, persona.id, HISTORIAL_MAX, administra, contexto.actor.id],
    );
    for (const m of movs.rows) {
      const destino = `«${m.etapa_destino_nombre}»`;
      const titulo =
        m.tipo === 'cambio_de_pipeline'
          ? `Pasó al pipeline «${m.pipeline ?? 'otro'}», etapa ${destino}`
          : m.etapa_origen_nombre === null
            ? `Entró a ${destino}${m.pipeline ? ` en «${m.pipeline}»` : ''}`
            : `Pasó de «${m.etapa_origen_nombre}» a ${destino}`;
      let detalle: string;
      if (m.origen === 'automatico') detalle = `Colocación automática: ${motivoAutomaticoEnPalabras(m.regla_auto)}.`;
      else if (m.disparador_nombre) detalle = `La movió la regla «${m.disparador_nombre}».`;
      else if (m.regla_etiqueta) detalle = `La movió la regla de la etiqueta «${m.regla_etiqueta}».`;
      else if (m.origen === 'etapa_borrada') detalle = 'Se borró la etapa en la que estaba y pasó aquí.';
      else if (m.origen === 'panel') detalle = m.quien ? `La movió ${m.quien} desde el CRM.` : 'La movieron desde el CRM.';
      else detalle = m.quien ? `La movió ${m.quien}.` : 'La movieron desde Chatwoot o una regla.';
      eventos.push({ tipo: 'movimiento', en: new Date(m.movido_en).toISOString(), titulo, detalle, estado: 'hecha' });
    }

    // Lo que hicieron las reglas: las de «en una etapa» van por la persona; las demás, por sus conversaciones.
    const conversaciones = this.lectura?.estado().disponible
      ? this.lectura
          .todas()
          .filter(c => (c.ficha?.tipo === persona.tipo && c.ficha.id === persona.id) || (datos.telefonoHash !== null && c.identidadHash === datos.telefonoHash))
          .map(c => c.id)
      : [];
    const ejecs = await this.db.query<{
      nombre: string;
      detalle: string;
      estado: 'pendiente' | 'hecha' | 'omitida' | 'fallida';
      ultimo_error: string | null;
      pasos: unknown;
      proximo_intento_en: Date | string;
      creado_en: Date | string;
    }>(
      `SELECT nombre, detalle, estado, ultimo_error, pasos, proximo_intento_en, creado_en FROM disparador_ejecuciones
       WHERE cuenta_id = $1 AND (${columna} = $2 OR chatwoot_conversacion_id = ANY($3::int[]))
       ORDER BY creado_en DESC LIMIT $4`,
      [cuentaId, persona.id, conversaciones, HISTORIAL_MAX],
    );
    for (const e of ejecs.rows) {
      const hechas = pasosGuardados(e.pasos).filter(p => p.estado === 'hecha').map(p => p.detalle);
      const detalle =
        e.estado === 'hecha'
          ? hechas.join(' ') || 'Se hizo.'
          : e.estado === 'pendiente'
            ? `Se hará el ${fechaBogota(e.proximo_intento_en)} si sigue igual.`
            : e.estado === 'omitida'
              ? `No se hizo: ${e.ultimo_error ?? 'ya no se cumplía.'}`
              : `No se pudo: ${e.ultimo_error ?? 'error desconocido.'}`;
      eventos.push({ tipo: 'regla', en: new Date(e.creado_en).toISOString(), titulo: `Regla «${e.nombre}» (${e.detalle})`, detalle, estado: e.estado });
    }

    const acciones = await this.db.query<{ nombre: string; etapa_nombre: string; estado: 'pendiente' | 'hecha' | 'omitida' | 'fallida'; ultimo_error: string | null; creado_en: Date | string }>(
      `SELECT a.nombre, a.etapa_nombre, a.estado, a.ultimo_error, a.creado_en
       FROM pipeline_acciones_pendientes a JOIN pipelines pl ON pl.id = a.pipeline_id
       WHERE a.cuenta_id = $1 AND a.${columna} = $2 AND ($4::boolean OR ${visibleSql('pl', '$5')})
       ORDER BY a.creado_en DESC LIMIT $3`,
      [cuentaId, persona.id, HISTORIAL_MAX, administra, contexto.actor.id],
    );
    for (const a of acciones.rows) {
      const detalle =
        a.estado === 'hecha' ? 'Hecho.' : a.estado === 'pendiente' ? 'En curso.' : a.estado === 'omitida' ? `No se hizo: ${a.ultimo_error ?? ''}`.trim() : `No se pudo: ${a.ultimo_error ?? ''}`.trim();
      eventos.push({ tipo: 'accion_etapa', en: new Date(a.creado_en).toISOString(), titulo: `Al llegar a «${a.etapa_nombre}»: ${a.nombre}`, detalle, estado: a.estado });
    }

    // Los WhatsApp de campañas (los que sumó una regla y los demás): qué salió, qué espera y qué no salió y por qué.
    const envios = await this.db.query<{ campana: string; estado: string; motivo_exclusion: string | null; enviado_en: Date | string | null; creado_en: Date | string }>(
      `SELECT c.nombre AS campana, e.estado, e.motivo_exclusion, e.enviado_en, e.creado_en
       FROM envios_campana e JOIN campanas c ON c.id = e.campana_id
       WHERE e.cuenta_id = $1 AND e.${columna} = $2 ORDER BY e.creado_en DESC LIMIT $3`,
      [cuentaId, persona.id, HISTORIAL_MAX],
    );
    for (const e of envios.rows) {
      const estado = e.estado === 'enviado' ? 'hecha' : e.estado === 'pendiente' ? 'pendiente' : e.estado === 'excluido' ? 'omitida' : 'fallida';
      const detalle =
        e.estado === 'enviado'
          ? 'Se le envió.'
          : e.estado === 'pendiente'
            ? 'Sale en el horario de envío, si autorizó mensajes.'
            : e.estado === 'excluido'
              ? `No se le envió: ${e.motivo_exclusion ?? 'no cumplía las reglas de envío.'}`
              : 'No se pudo enviar.';
      eventos.push({ tipo: 'whatsapp', en: new Date(e.enviado_en ?? e.creado_en).toISOString(), titulo: `WhatsApp de la campaña «${e.campana}»`, detalle, estado });
    }

    eventos.sort((x, y) => y.en.localeCompare(x.en));
    return { persona, eventos: eventos.slice(0, HISTORIAL_MAX) };
  }

  //****  Apoyo  ****//

  private descifrar(valor: string | null): string {
    return valor ? this.cifrador.descifrar(valor) : '';
  }

  private async exigir(contexto: Contexto, permiso: (typeof PERMISO_PIPELINE)['leer']): Promise<string> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, permiso))) throw new ErrorProhibido();
    return cuentaId;
  }
}

function personaDeCuerpo(valor: unknown): PersonaPipeline {
  const o = valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
  const tipo = o['tipo'];
  if (tipo !== 'lead' && tipo !== 'cliente') throw new ErrorValidacion('Elige a la persona.', [{ campo: 'persona', mensaje: 'Lead o cliente.' }]);
  return { tipo: tipo as TipoPersonaPipeline, id: idValido(o['id']) };
}

/** «28 nov, 9:30 a. m.» en hora del negocio. */
function fechaBogota(valor: Date | string): string {
  return new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(valor));
}
