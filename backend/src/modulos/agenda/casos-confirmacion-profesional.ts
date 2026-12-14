import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ESTADOS_ESPERANDO_PROFESIONAL,
  FILTROS_CONFIRMACION_PROFESIONAL,
  NOMBRE_ESTADO_PROFESIONAL,
  RESPUESTAS_PROFESIONAL,
  TelefonoColombia,
  textoSinCanal,
  type AvisoAgendaVista,
  type CanalRespuestaProfesional,
  type EstadoCita,
  type EstadoConfirmacionProfesional,
  EVENTOS_AVISO_DE_LA_CLIENTE,
  type EventoAvisoAgenda,
  type FiltroConfirmacionProfesional,
  type FranjaHoraria,
  type ListaSolicitudesProfesional,
  type MotivoPropuestaInvalida,
  type PropuestaProfesional,
  type ResultadoRespuestaProfesional,
  type RespuestaProfesional,
  type SolicitudProfesionalVista,
  type TipoCita,
} from '../../comun/contratos';
import { ErrorEnvioNoIntentado, PROVEEDOR_MENSAJERIA, type ProveedorMensajeria } from '../../integraciones/puertos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoDeRuta, exigirVisible, filtroPropios } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { MaquinaCitas, SQL_ESTADOS_CITA_QUE_NO_OCUPAN } from '../../agenda/maquina-citas';
import { CasosAgenda } from './casos-agenda';
import { nombreEstadoCita } from './nombres-cita';
import { bandejaDePlantilla } from '../plantillas-whatsapp/bandeja-de-plantilla';
import {
  ESTADO_POR_RESPUESTA,
  MAX_INTENTOS_PROFESIONAL,
  MOTIVO_SIN_CANAL,
  OPCIONES_CONFIRMACION_PROFESIONAL,
  RELOJ_CONFIRMACION_PROFESIONAL,
  aceptaRespuesta,
  citaTrasRespuesta,
  decidirSolicitud,
  diaBogota,
  duracionParaHuecos,
  faltasCanal,
  fechaLegible,
  siguienteHueco,
  textoAviso,
  validarPropuesta,
  variablesAviso,
  type OpcionesConfirmacionProfesional,
  type RelojConfirmacionProfesional,
} from './reglas-confirmacion-profesional';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Tope de filas por consulta del panel y por vuelta del trabajo. */
const TOPE = 200;

/** Lo que el trabajo programado hizo en una vuelta. Es la traza de cada corrida. */
export interface ResultadoVueltaProfesional {
  avisados: number;
  sinCanal: number;
  fallidos: number;
  escaladas: number;
  liberadas: number;
  cerradas: number;
}

interface FilaSolicitud {
  id: string;
  cuenta_id: string;
  cita_id: string;
  profesional_id: string;
  estado: EstadoConfirmacionProfesional;
  intentos: number;
  ultimo_intento_en: Date | null;
  propuesta_inicio: Date | null;
  propuesta_fin: Date | null;
  propuesta_valida: boolean | null;
  propuesta_motivo: MotivoPropuestaInvalida | null;
  sugerencia_inicio: Date | null;
  sugerencia_fin: Date | null;
  respuesta_id_externo: string | null;
}

interface FilaCitaSolicitud extends FilaSolicitud {
  cita_estado: EstadoCita;
  cita_inicio: Date;
  cita_fin: Date;
  cita_tipo: TipoCita;
  cita_es_demo: boolean;
}

interface Respondiente {
  canal: CanalRespuestaProfesional;
  /** Quien queda como autor: en el panel, la persona; en WhatsApp, el usuario del profesional. */
  actorId: string | null;
  solicitudId: string;
  nota: string | null;
  propuestaInicio: Date | null;
  idRespuesta: string | null;
}

const COLUMNAS_SOLICITUD = `s.id, s.cuenta_id, s.cita_id, s.profesional_id, s.estado, s.intentos, s.ultimo_intento_en,
  s.propuesta_inicio, s.propuesta_fin, s.propuesta_valida, s.propuesta_motivo, s.sugerencia_inicio, s.sugerencia_fin,
  s.respuesta_id_externo`;

/**
 * Confirmación de la cita por el profesional.
 *
 * - **Solicitud.** Nace con la cita (`casos-agenda.crearCita`, misma
 *   transacción): una por cita, en `pendiente`.
 * - **Avisos.** El trabajo programado (`procesar`, cada 5 min) manda hasta
 *   tres avisos por `PROVEEDOR_MENSAJERIA`, con la plantilla de tres botones y
 *   el espaciamiento configurado. Solo si `CRM_CONFIRMACION_PROFESIONAL` está
 *   encendido **y** el profesional tiene teléfono **y** hay plantilla; si
 *   falta algo no envía, lo deja escrito y el panel lo muestra («aviso sin
 *   canal: falta …»). Cada aviso es único por (cita, número): repetir la
 *   vuelta no reenvía.
 * - **Respuestas.** Por WhatsApp (ruta interna con token de servicio y el
 *   teléfono del remitente igual al del profesional) o en el panel (permiso
 *   Agenda y confirmaciones: lo dijo por teléfono). Confirmar pasa la
 *   cita a `confirmada_local`; rechazar la libera y deja la siguiente
 *   disponibilidad como sugerencia; proponer otra guarda la hora y dice si
 *   cabe. En esta ronda **no se escribe al cliente**.
 * - **Sin respuesta.** Tres avisos y el espaciamiento cumplido: `escalada`,
 *   aviso a supervisión y la misma política de liberación de
 *   `casos-confirmaciones` (solo una cita que siga en `propuesta`).
 */
@Injectable()
export class CasosConfirmacionProfesional {
  private readonly log = new Logger('ConfirmacionProfesional');
  private readonly maquina = new MaquinaCitas();

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(Cifrador) private readonly cifrador: Cifrador,
    @Inject(CasosAgenda) private readonly agenda: CasosAgenda,
    @Inject(PROVEEDOR_MENSAJERIA) private readonly mensajeria: ProveedorMensajeria,
    @Inject(OPCIONES_CONFIRMACION_PROFESIONAL) private readonly opciones: OpcionesConfirmacionProfesional,
    @Inject(RELOJ_CONFIRMACION_PROFESIONAL) private readonly reloj: RelojConfirmacionProfesional,
  ) {}

  //*************************************************//
  //****  Panel                                  ****//
  //*************************************************//

  /**
   * Solicitudes de la cuenta. `filtro`: `esperando` (por defecto: pendientes o
   * escaladas de citas vivas y por venir, de la más próxima a la más lejana),
   * `respondidas` o `todas` (de la más reciente a la más antigua). Sin las de
   * demostración: no son trabajo de nadie.
   */
  async listar(contexto: Contexto, query: Record<string, unknown> = {}): Promise<ListaSolicitudesProfesional> {
    const cuentaId = exigirCuenta(contexto);
    const filtro = this.leerFiltro(query.filtro);
    const ahora = this.reloj();
    const condiciones: Record<FiltroConfirmacionProfesional, string> = {
      esperando: `s.estado IN ('pendiente', 'escalada') AND c.estado IN ('propuesta', 'confirmada_local') AND c.fin > $2`,
      respondidas: `s.estado IN ('confirmada', 'rechazada', 'propone_otra') AND $2::timestamptz IS NOT NULL`,
      todas: `$2::timestamptz IS NOT NULL`,
    };
    const orden = filtro === 'esperando' ? 'c.inicio, s.id' : 'coalesce(s.respondida_en, s.creado_en) DESC, s.id';
    // Ámbito «propios» de `cita:leer` (`ambito-propios.ts`): solo las solicitudes de sus citas.
    const ambito = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const consulta = await this.db.query<FilaVista>(
      `SELECT ${COLUMNAS_SOLICITUD}, s.respondida_en, s.canal_respuesta, s.nota, s.escalada_en, s.creado_en,
              c.estado AS cita_estado, c.inicio AS cita_inicio, c.fin AS cita_fin, c.tipo AS cita_tipo,
              e.nombre_visible AS profesional_nombre, (u.telefono_cifrado IS NOT NULL) AS tiene_telefono,
              p.nombres_cifrado, p.primer_apellido_cifrado, ur.nombre_completo AS respondida_por_nombre
       FROM confirmaciones_profesional s
       JOIN citas c ON c.id = s.cita_id
       JOIN profesionales e ON e.id = s.profesional_id
       JOIN usuarios u ON u.id = e.usuario_id
       JOIN clientes p ON p.id = c.cliente_id
       LEFT JOIN usuarios ur ON ur.id = s.respondida_por
       WHERE s.cuenta_id = $1 AND ${condiciones[filtro]} AND NOT c.es_demo AND NOT e.es_demo${filtroPropios('cita', ambito, 'c', '$1', '$3::uuid')}
       ORDER BY ${orden}
       LIMIT ${TOPE}`,
      [cuentaId, ahora, contexto.actor.id],
    );
    return {
      items: consulta.rows.map(fila => this.vista(fila)),
      canal: {
        interruptor: this.opciones.encendido,
        plantilla: this.opciones.plantilla !== null,
        espacioMinutos: this.opciones.espacioMinutos,
        maxIntentos: MAX_INTENTOS_PROFESIONAL,
      },
    };
  }

  /** Recepción registra lo que el profesional dijo por teléfono. */
  async registrarEnPanel(
    contexto: Contexto,
    solicitudId: string,
    respuesta: RespuestaProfesional,
    cuerpo: unknown,
  ): Promise<ResultadoRespuestaProfesional> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(solicitudId)) throw new ErrorNoEncontrado('No encontramos esa solicitud.');
    const origen = this.objeto(cuerpo);
    const nota = this.leerNota(origen.nota);
    const propuestaInicio = respuesta === 'proponer_otra' ? this.leerInstante(origen.inicio, 'inicio', true) : null;
    const existe = await this.db.query<{ cita_id: string }>(`SELECT cita_id FROM confirmaciones_profesional WHERE id = $1 AND cuenta_id = $2`, [solicitudId, cuentaId]);
    if (!existe.rows[0]) throw new ErrorNoEncontrado('No encontramos esa solicitud.');
    await exigirVisible(this.db, contexto, cuentaId, 'cita', existe.rows[0].cita_id);
    return this.aplicar(solicitudId, respuesta, {
      canal: 'panel',
      actorId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      nota,
      propuestaInicio,
      idRespuesta: null,
    });
  }

  //*************************************************//
  //****  WhatsApp (ruta interna)                ****//
  //*************************************************//

  /**
   * El profesional pulsó un botón del aviso. La llama el servicio que recibe
   * los mensajes de WhatsApp, con el token de servicio. Solo vale si el
   * teléfono del remitente es el del profesional de esa cita.
   */
  async responderPorWhatsapp(cuerpo: unknown): Promise<ResultadoRespuestaProfesional> {
    const origen = this.objeto(cuerpo);
    const respuesta = origen.respuesta;
    if (typeof respuesta !== 'string' || !(RESPUESTAS_PROFESIONAL as readonly string[]).includes(respuesta)) {
      throw new ErrorValidacion('Respuesta no reconocida.', [{ campo: 'respuesta', mensaje: `Usa: ${RESPUESTAS_PROFESIONAL.join(', ')}.` }]);
    }
    const telefono = typeof origen.telefono === 'string' ? TelefonoColombia.parse(origen.telefono)?.e164 ?? null : null;
    if (!telefono) throw new ErrorValidacion('Falta el teléfono del remitente.', [{ campo: 'telefono', mensaje: 'Celular colombiano en E.164.' }]);
    const idRespuesta = this.leerIdExterno(origen.idRespuesta, 'idRespuesta');
    const idExternoMensaje = this.leerIdExterno(origen.idExternoMensaje, 'idExternoMensaje');
    const solicitudId = typeof origen.solicitudId === 'string' && ES_UUID.test(origen.solicitudId) ? origen.solicitudId : null;
    if (!solicitudId && !idExternoMensaje) {
      throw new ErrorValidacion('Indica a qué aviso responde.', [{ campo: 'solicitudId', mensaje: 'solicitudId o idExternoMensaje.' }]);
    }
    const propuestaInicio =
      respuesta === 'proponer_otra' && origen.propuestaInicio !== undefined ? this.leerInstante(origen.propuestaInicio, 'propuestaInicio', true) : null;

    const encontrada = await this.db.query<{ id: string; cuenta_id: string; usuario_id: string; telefono_cifrado: string | null }>(
      `SELECT s.id, s.cuenta_id, e.usuario_id, u.telefono_cifrado
       FROM confirmaciones_profesional s
       JOIN profesionales e ON e.id = s.profesional_id
       JOIN usuarios u ON u.id = e.usuario_id
       WHERE ($1::uuid IS NOT NULL AND s.id = $1::uuid)
          OR ($2::text IS NOT NULL AND s.id = (SELECT i.solicitud_id FROM intentos_confirmacion_profesional i WHERE i.id_externo = $2::text LIMIT 1))
       LIMIT 1`,
      [solicitudId, idExternoMensaje],
    );
    const fila = encontrada.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos el aviso al que responde.');

    const delProfesional = fila.telefono_cifrado ? TelefonoColombia.parse(this.cifrador.descifrar(fila.telefono_cifrado))?.e164 ?? null : null;
    const solicitudAuditoria = randomUUID();
    if (!delProfesional || delProfesional !== telefono) {
      // Sin el número en la auditoría (Auditor quita `telefono`): basta con saber que no coincidió.
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id,
        actorId: null,
        accion: 'profesional_respuesta_remitente_invalido',
        recurso: 'confirmacion_profesional',
        recursoId: fila.id,
        solicitudId: solicitudAuditoria,
        despues: { respuesta, profesionalTieneTelefono: delProfesional !== null },
      });
      throw new ErrorProhibido('El remitente no es el profesional de esta cita.');
    }
    return this.aplicar(fila.id, respuesta as RespuestaProfesional, {
      canal: 'whatsapp',
      actorId: fila.usuario_id,
      solicitudId: solicitudAuditoria,
      nota: null,
      propuestaInicio,
      idRespuesta,
    });
  }

  //*************************************************//
  //****  Aplicar una respuesta                  ****//
  //*************************************************//

  private async aplicar(
    solicitudId: string,
    respuesta: RespuestaProfesional,
    quien: Respondiente,
  ): Promise<ResultadoRespuestaProfesional> {
    const ahora = this.reloj();
    const nuevoEstado = ESTADO_POR_RESPUESTA[respuesta];

    const salida = await this.db.transaccion(async cliente => {
      const leida = await cliente.query<FilaCitaSolicitud>(
        `SELECT ${COLUMNAS_SOLICITUD}, c.estado AS cita_estado, c.inicio AS cita_inicio, c.fin AS cita_fin, c.tipo AS cita_tipo,
                c.es_demo AS cita_es_demo
         FROM confirmaciones_profesional s JOIN citas c ON c.id = s.cita_id
         WHERE s.id = $1
         FOR UPDATE OF s, c`,
        [solicitudId],
      );
      const fila = leida.rows[0];
      if (!fila) throw new ErrorNoEncontrado('No encontramos esa solicitud.');

      // Idempotencia: la misma respuesta de WhatsApp entregada dos veces.
      if (quien.idRespuesta && fila.respuesta_id_externo === quien.idRespuesta) {
        return { fila, aplicada: false, citaEstado: fila.cita_estado, propuesta: this.propuestaDe(fila) };
      }
      // La misma respuesta otra vez (doble clic, o el profesional pulsa dos veces): no cambia nada.
      const mismaPropuesta =
        respuesta !== 'proponer_otra' ||
        (quien.propuestaInicio?.getTime() ?? null) === (fila.propuesta_inicio ? new Date(fila.propuesta_inicio).getTime() : null);
      if (fila.estado === nuevoEstado && mismaPropuesta) {
        return { fila, aplicada: false, citaEstado: fila.cita_estado, propuesta: this.propuestaDe(fila) };
      }
      if (!aceptaRespuesta(fila.estado)) {
        if (fila.estado === 'sin_respuesta') {
          throw new ErrorReglaNegocio('La cita ya salió de la agenda: no hay nada que confirmar.');
        }
        throw new ErrorConflicto(`El profesional ya respondió: ${NOMBRE_ESTADO_PROFESIONAL[fila.estado]}.`);
      }
      const citaDestino = citaTrasRespuesta(respuesta, fila.cita_estado);
      if (!citaDestino) {
        throw new ErrorReglaNegocio(`La cita ya está ${nombreEstadoCita(fila.cita_estado)}: no admite esa respuesta del profesional.`);
      }
      if (citaDestino !== fila.cita_estado && !this.maquina.permite(fila.cita_estado, citaDestino)) {
        throw new ErrorReglaNegocio(`Una cita ${nombreEstadoCita(fila.cita_estado)} no puede quedar ${nombreEstadoCita(citaDestino)}.`);
      }

      // Proponer otra: se guarda la hora (con la duración de la cita) y si cabe.
      let propuesta: PropuestaProfesional | null = null;
      if (respuesta === 'proponer_otra' && quien.propuestaInicio) {
        const duracion = new Date(fila.cita_fin).getTime() - new Date(fila.cita_inicio).getTime();
        const fin = new Date(quien.propuestaInicio.getTime() + duracion);
        const motivo = await this.motivoPropuesta(cliente, fila, quien.propuestaInicio, fin, ahora);
        propuesta = { inicio: quien.propuestaInicio.toISOString(), fin: fin.toISOString(), valida: motivo === null, motivo };
      }

      if (citaDestino !== fila.cita_estado) {
        await cliente.query(
          `UPDATE citas SET estado = $2::text,
                  confirmada_por = CASE WHEN $2::text = 'confirmada_local' THEN $3::uuid ELSE confirmada_por END
           WHERE id = $1 AND estado = $4::text`,
          [fila.cita_id, citaDestino, quien.actorId, fila.cita_estado],
        );
      }
      await cliente.query(
        `UPDATE confirmaciones_profesional
         SET estado = $2::text, respondida_en = $3, respondida_por = $4, canal_respuesta = $5::text,
             respuesta_id_externo = coalesce($6::text, respuesta_id_externo), nota = coalesce($7::text, nota),
             propuesta_inicio = CASE WHEN $2::text = 'propone_otra' THEN $8::timestamptz ELSE propuesta_inicio END,
             propuesta_fin = CASE WHEN $2::text = 'propone_otra' THEN $9::timestamptz ELSE propuesta_fin END,
             propuesta_valida = CASE WHEN $2::text = 'propone_otra' THEN $10::boolean ELSE propuesta_valida END,
             propuesta_motivo = CASE WHEN $2::text = 'propone_otra' THEN $11::text ELSE propuesta_motivo END
         WHERE id = $1`,
        [
          solicitudId,
          nuevoEstado,
          ahora,
          quien.actorId,
          quien.canal,
          quien.idRespuesta,
          quien.nota,
          propuesta?.inicio ?? null,
          propuesta?.fin ?? null,
          propuesta ? propuesta.valida : null,
          propuesta?.motivo ?? null,
        ],
      );
      return { fila, aplicada: true, citaEstado: citaDestino, propuesta: propuesta ?? (nuevoEstado === 'propone_otra' ? null : this.propuestaDe(fila)) };
    });

    const { fila } = salida;
    if (!salida.aplicada) {
      return this.resultado(fila, fila.estado, salida.citaEstado, false, salida.propuesta, this.sugerenciaDe(fila));
    }

    // Tras un rechazo, la siguiente disponibilidad del mismo profesional
    // (ya con el hueco libre), para recepción o la asesora.
    let sugerencia: FranjaHoraria | null = null;
    if (respuesta === 'rechazar') {
      sugerencia = await this.calcularSugerencia(fila, ahora);
      await this.db.query(
        `UPDATE confirmaciones_profesional SET sugerencia_inicio = $2, sugerencia_fin = $3 WHERE id = $1`,
        [solicitudId, sugerencia?.inicio ?? null, sugerencia?.fin ?? null],
      );
      await this.avisar(fila, 'profesional_rechazo', 'recepcion', `rechazo:${solicitudId}`,
        sugerencia ? `Siguiente disponibilidad: ${fechaLegible(new Date(sugerencia.inicio))}` : 'Sin disponibilidad del profesional en 14 días.');
    }
    if (respuesta === 'proponer_otra') {
      const p = salida.propuesta;
      await this.avisar(fila, 'profesional_propone_otra', 'recepcion', `propone:${solicitudId}:${p?.inicio ?? 'sin_hora'}`,
        p ? `Propone ${fechaLegible(new Date(p.inicio))}${p.valida ? ' (cabe en su agenda)' : ` (no cabe: ${p.motivo})`}` : 'Propone otra hora sin decir cuál: llamar al profesional.');
    }

    await this.auditor.registrar({
      cuentaId: fila.cuenta_id,
      actorId: quien.actorId,
      accion: `profesional_${nuevoEstado}`,
      recurso: 'confirmacion_profesional',
      recursoId: solicitudId,
      solicitudId: quien.solicitudId,
      antes: { estado: fila.estado, citaEstado: fila.cita_estado },
      despues: {
        estado: nuevoEstado,
        citaEstado: salida.citaEstado,
        canal: quien.canal,
        ...(salida.propuesta ? { propuestaValida: salida.propuesta.valida, propuestaMotivo: salida.propuesta.motivo } : {}),
        ...(respuesta === 'rechazar' ? { haySugerencia: sugerencia !== null } : {}),
      },
    });
    if (salida.citaEstado !== fila.cita_estado) {
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id,
        actorId: quien.actorId,
        accion: 'cita_transicion',
        recurso: 'cita',
        recursoId: fila.cita_id,
        solicitudId: quien.solicitudId,
        antes: { estado: fila.cita_estado },
        despues: { estado: salida.citaEstado, origen: 'profesional', canal: quien.canal },
      });
    }
    return this.resultado(fila, nuevoEstado, salida.citaEstado, true, salida.propuesta, sugerencia ?? this.sugerenciaDe(fila));
  }

  //*************************************************//
  //****  Trabajo programado                     ****//
  //*************************************************//

  /**
   * Una vuelta del trabajo: por cada solicitud `pendiente` decide (reglas puras)
   * si cerrarla, esperar, mandar el siguiente aviso o escalar. Idempotente:
   * cada paso es una actualización condicionada al estado leído y cada aviso
   * es único por (cita, número). Sin cuenta, barre todas (trabajo programado);
   * con cuenta, solo la suya.
   */
  async procesar(cuentaId?: string): Promise<ResultadoVueltaProfesional> {
    const ahora = this.reloj();
    const resultado: ResultadoVueltaProfesional = { avisados: 0, sinCanal: 0, fallidos: 0, escaladas: 0, liberadas: 0, cerradas: 0 };
    const solicitudId = randomUUID();
    const filas = await this.db.query<FilaCitaSolicitud>(
      `SELECT ${COLUMNAS_SOLICITUD}, c.estado AS cita_estado, c.inicio AS cita_inicio, c.fin AS cita_fin, c.tipo AS cita_tipo,
              c.es_demo AS cita_es_demo
       FROM confirmaciones_profesional s JOIN citas c ON c.id = s.cita_id
       WHERE s.estado = 'pendiente' AND ($1::uuid IS NULL OR s.cuenta_id = $1)
       ORDER BY s.creado_en, s.id
       LIMIT ${TOPE}`,
      [cuentaId ?? null],
    );
    for (const fila of filas.rows) {
      const accion = decidirSolicitud(
        { estado: fila.estado, intentos: fila.intentos, ultimoIntentoEn: fila.ultimo_intento_en ? new Date(fila.ultimo_intento_en) : null },
        { estado: fila.cita_estado, inicio: new Date(fila.cita_inicio) },
        ahora,
        this.opciones.espacioMinutos,
      );
      if (accion.tipo === 'cerrar') {
        const cerrada = await this.db.query(
          `UPDATE confirmaciones_profesional SET estado = 'sin_respuesta', cerrada_motivo = $2 WHERE id = $1 AND estado = 'pendiente'`,
          [fila.id, accion.motivo],
        );
        if ((cerrada.rowCount ?? 0) > 0) {
          resultado.cerradas += 1;
          await this.auditor.registrar({
            cuentaId: fila.cuenta_id, actorId: null, accion: 'profesional_sin_respuesta', recurso: 'confirmacion_profesional',
            recursoId: fila.id, solicitudId, antes: { estado: 'pendiente', intentos: fila.intentos }, despues: { estado: 'sin_respuesta', motivo: accion.motivo },
          });
        }
      } else if (accion.tipo === 'escalar') {
        const r = await this.escalar(fila, ahora, solicitudId);
        resultado.escaladas += r.escalada ? 1 : 0;
        resultado.liberadas += r.liberada ? 1 : 0;
      } else if (accion.tipo === 'avisar') {
        const r = await this.enviarAviso(fila, accion.numero, ahora, solicitudId);
        if (r === 'enviado') resultado.avisados += 1;
        else if (r === 'fallido') resultado.fallidos += 1;
        else if (r === 'sin_canal') resultado.sinCanal += 1;
      }
    }
    if (resultado.avisados + resultado.fallidos + resultado.escaladas + resultado.cerradas > 0) {
      this.log.log(
        `Confirmación del profesional: avisos ${resultado.avisados}, fallidos ${resultado.fallidos}, sin canal ${resultado.sinCanal}, escaladas ${resultado.escaladas}, liberadas ${resultado.liberadas}, cerradas ${resultado.cerradas}`,
      );
    }
    return resultado;
  }

  /**
   * Manda el aviso número `numero`. Devuelve qué pasó:
   * - `sin_canal`: falta interruptor, teléfono o plantilla, o es de
   *   demostración, o el proveedor dijo que no lo intentó. No cuenta como
   *   intento; queda el motivo en la solicitud.
   * - `repetido`: ese aviso ya existía (otra vuelta lo está mandando).
   * - `enviado` / `fallido`: salió, o falló sin saber si llegó (cuenta como
   *   intento y no se repite: nunca se reintenta para siempre).
   */
  private async enviarAviso(
    fila: FilaCitaSolicitud,
    numero: number,
    ahora: Date,
    solicitudId: string,
  ): Promise<'sin_canal' | 'repetido' | 'enviado' | 'fallido'> {
    const datos = await this.db.query<{ nombre_visible: string; telefono_cifrado: string | null; es_demo: boolean }>(
      `SELECT e.nombre_visible, u.telefono_cifrado, e.es_demo
       FROM profesionales e JOIN usuarios u ON u.id = e.usuario_id WHERE e.id = $1`,
      [fila.profesional_id],
    );
    const profesional = datos.rows[0];
    if (!profesional) return 'sin_canal';
    const telefono = profesional.telefono_cifrado ? TelefonoColombia.parse(this.cifrador.descifrar(profesional.telefono_cifrado))?.e164 ?? null : null;
    const faltas = faltasCanal(this.opciones, telefono !== null);
    if (faltas.length > 0) {
      await this.marcarSinCanal(fila.id, MOTIVO_SIN_CANAL[faltas[0]!], textoSinCanal(faltas));
      return 'sin_canal';
    }

    const intentoId = randomUUID();
    const insertado = await this.db.query<{ referencia: string }>(
      `INSERT INTO intentos_confirmacion_profesional (id, cuenta_id, solicitud_id, cita_id, numero)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cita_id, numero) DO NOTHING
       RETURNING referencia`,
      [intentoId, fila.cuenta_id, fila.id, fila.cita_id, numero],
    );
    const clave = insertado.rows[0]?.referencia;
    if (!clave) return 'repetido';

    const inicio = new Date(fila.cita_inicio);
    try {
      // por la bandeja de la WABA de la plantilla; sin copia en el CRM, CHATWOOT_INBOX_ID (como antes).
      const bandeja = await bandejaDePlantilla(this.db, fila.cuenta_id, this.opciones.plantilla!);
      const enviado = await this.mensajeria.enviar({
        destinatario: telefono!,
        ...(bandeja ? { bandeja } : {}),
        nombre: profesional.nombre_visible,
        texto: textoAviso(profesional.nombre_visible, inicio, fila.cita_tipo),
        plantilla: this.opciones.plantilla!,
        variables: { body: variablesAviso(profesional.nombre_visible, inicio, fila.cita_tipo) },
        // Si el profesional escribe en vez de pulsar, lo ve recepción, que es quien confirma las citas.
        equipo: 'recepcion',
        etiqueta: 'confirmacion-profesional',
        referencia: clave,
      });
      await this.db.query(
        `UPDATE intentos_confirmacion_profesional SET estado = 'enviado', id_externo = $2, enviado_en = $3 WHERE id = $1`,
        [intentoId, enviado.idExterno, ahora],
      );
      await this.contarIntento(fila.id, numero, ahora);
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id, actorId: null, accion: 'profesional_aviso_enviado', recurso: 'confirmacion_profesional',
        recursoId: fila.id, solicitudId, despues: { numero, referencia: clave },
      });
      return 'enviado';
    } catch (error) {
      if (error instanceof ErrorEnvioNoIntentado) {
        // No se escribió nada en el canal: se borra el aviso y la próxima vuelta lo intenta otra vez.
        await this.db.query(`DELETE FROM intentos_confirmacion_profesional WHERE id = $1 AND estado = 'encolado'`, [intentoId]);
        await this.marcarSinCanal(fila.id, `proveedor_${error.motivo}`, error.message.slice(0, 300));
        return 'sin_canal';
      }
      await this.db.query(
        `UPDATE intentos_confirmacion_profesional SET estado = 'fallido', error = $2 WHERE id = $1`,
        [intentoId, String((error as Error).message ?? error).slice(0, 300)],
      );
      await this.contarIntento(fila.id, numero, ahora);
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id, actorId: null, accion: 'profesional_aviso_fallido', recurso: 'confirmacion_profesional',
        recursoId: fila.id, solicitudId, despues: { numero, referencia: clave },
      });
      this.log.warn(`Aviso ${numero} al profesional de la cita ${fila.cita_id} falló: ${(error as Error).message}`);
      return 'fallido';
    }
  }

  /** Cuenta el intento solo si nadie lo contó ya (dos vueltas a la vez no suman dos). */
  private async contarIntento(id: string, numero: number, ahora: Date): Promise<void> {
    await this.db.query(
      `UPDATE confirmaciones_profesional
       SET intentos = $2::int, ultimo_intento_en = $3, sin_canal_motivo = NULL, sin_canal_detalle = NULL
       WHERE id = $1 AND intentos = $2::int - 1`,
      [id, numero, ahora],
    );
  }

  private async marcarSinCanal(id: string, motivo: string, detalle: string): Promise<void> {
    await this.db.query(
      `UPDATE confirmaciones_profesional SET sin_canal_motivo = $2::text, sin_canal_detalle = $3::text
       WHERE id = $1 AND (sin_canal_motivo IS DISTINCT FROM $2::text OR sin_canal_detalle IS DISTINCT FROM $3::text)`,
      [id, motivo, detalle.slice(0, 300)],
    );
  }

  /**
   * Tres avisos sin respuesta: escala a supervisión y aplica al hueco la misma
   * política de `casos-confirmaciones.procesarPendientes` (solo se libera una
   * cita que siga en `propuesta`, con una actualización condicionada y
   * auditada sin actor). Una cita ya confirmada por el cliente no se toca: lo
   * decide supervisión. Tampoco una propuesta en la que el cliente pulsó
   * «Confirmo» en un recordatorio (
   * «Con «Confirmo» no se libera», sin excepción; `citas.confirmo_cliente_en`,
   * migración 054): se escala igual y la cita sigue `propuesta`.
   */
  private async escalar(fila: FilaCitaSolicitud, ahora: Date, solicitudId: string): Promise<{ escalada: boolean; liberada: boolean }> {
    const escalada = await this.db.query(
      `UPDATE confirmaciones_profesional SET estado = 'escalada', escalada_en = $2 WHERE id = $1 AND estado = 'pendiente'`,
      [fila.id, ahora],
    );
    if ((escalada.rowCount ?? 0) === 0) return { escalada: false, liberada: false };
    await this.avisar(fila, 'profesional_escalada', 'supervision', `escalada:${fila.id}`,
      `${MAX_INTENTOS_PROFESIONAL} avisos al profesional sin respuesta.`);
    await this.auditor.registrar({
      cuentaId: fila.cuenta_id, actorId: null, accion: 'profesional_escalada', recurso: 'confirmacion_profesional',
      recursoId: fila.id, solicitudId, antes: { estado: 'pendiente', intentos: fila.intentos }, despues: { estado: 'escalada', citaEstado: fila.cita_estado },
    });
    const liberada = await this.db.query(
      `UPDATE citas SET estado = 'liberada' WHERE id = $1 AND estado = 'propuesta' AND confirmo_cliente_en IS NULL`,
      [fila.cita_id],
    );
    if ((liberada.rowCount ?? 0) === 0) return { escalada: true, liberada: false };
    await this.auditor.registrar({
      cuentaId: fila.cuenta_id, actorId: null, accion: 'cita_liberada_sin_respuesta_profesional', recurso: 'cita',
      recursoId: fila.cita_id, solicitudId, antes: { estado: 'propuesta' },
      despues: { estado: 'liberada', motivo: `${MAX_INTENTOS_PROFESIONAL} avisos al profesional sin respuesta` },
    });
    return { escalada: true, liberada: true };
  }

  //*************************************************//
  //**** Avisos de agenda ****//
  //*************************************************//

  /**
   * Avisos de la cuenta: por defecto, los que nadie ha visto; con `todos`, los 200 más recientes. Los que pide la
   * cliente (cambiar la cita, confirmó una cita que ya no estaba) van primero: Recepción tiene que actuar con ella.
   */
  async avisos(contexto: Contexto, query: Record<string, unknown> = {}): Promise<{ items: AvisoAgendaVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const todos = query.todos === '1' || query.todos === 'true' || query.todos === true;
    // Ámbito «propios» de `cita:leer` (`ambito-propios.ts`): los avisos de sus citas (y los que no son de una cita).
    const ambito = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const consulta = await this.db.query<{
      id: string; cita_id: string | null; evento: EventoAvisoAgenda; para: 'recepcion' | 'supervision'; inicio: Date | null;
      detalle: string | null; creado_en: Date; visto_en: Date | null; profesional_nombre: string | null; cliente_id: string | null;
    }>(
      `SELECT a.id, a.cita_id, a.evento, a.para, a.inicio, a.detalle, a.creado_en, a.visto_en, e.nombre_visible AS profesional_nombre,
              c.cliente_id
       FROM avisos_agenda a
       LEFT JOIN profesionales e ON e.id = a.profesional_id
       LEFT JOIN citas c ON c.id = a.cita_id AND c.cuenta_id = a.cuenta_id
       WHERE a.cuenta_id = $1 AND ($2::boolean OR a.visto_en IS NULL)
         -- Lo de demostración no es trabajo de nadie: no sale en la bandeja.
         AND NOT coalesce(c.es_demo, false) AND NOT coalesce(e.es_demo, false)
         AND (a.cita_id IS NULL OR (c.id IS NOT NULL${filtroPropios('cita', ambito, 'c', '$1', '$4::uuid')}))
       ORDER BY (a.evento = ANY($3::text[])) DESC, a.creado_en DESC, a.id
       LIMIT ${TOPE}`,
      [cuentaId, todos, [...EVENTOS_AVISO_DE_LA_CLIENTE], contexto.actor.id],
    );
    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        citaId: fila.cita_id,
        clienteId: fila.cliente_id ?? null,
        evento: fila.evento,
        para: fila.para,
        citaInicio: fila.inicio ? new Date(fila.inicio).toISOString() : null,
        profesionalNombre: fila.profesional_nombre,
        detalle: fila.detalle,
        creadoEn: new Date(fila.creado_en).toISOString(),
        vistoEn: fila.visto_en ? new Date(fila.visto_en).toISOString() : null,
      })),
    };
  }

  /** Marcar un aviso como visto. Repetirlo no cambia quién lo vio primero. */
  async marcarVisto(contexto: Contexto, avisoId: string): Promise<{ visto: true }> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(avisoId)) throw new ErrorNoEncontrado('No encontramos ese aviso.');
    const existe = await this.db.query<{ visto_en: Date | null; cita_id: string | null }>(`SELECT visto_en, cita_id FROM avisos_agenda WHERE id = $1 AND cuenta_id = $2`, [avisoId, cuentaId]);
    if (!existe.rows[0]) throw new ErrorNoEncontrado('No encontramos ese aviso.');
    const citaDelAviso = existe.rows[0].cita_id;
    if (citaDelAviso) await exigirVisible(this.db, contexto, cuentaId, 'cita', citaDelAviso);
    await this.db.query(
      `UPDATE avisos_agenda SET visto_en = $3, visto_por = $4 WHERE id = $1 AND cuenta_id = $2 AND visto_en IS NULL`,
      [avisoId, cuentaId, this.reloj(), contexto.actor.id],
    );
    return { visto: true };
  }

  /** Aviso del CRM en el panel (los de por cambio de la cita los escribe el disparador de la 045). Idempotente por `referencia`. */
  private async avisar(fila: FilaSolicitud & { cita_inicio: Date }, evento: EventoAvisoAgenda, para: 'recepcion' | 'supervision', clave: string, detalle: string): Promise<void> {
    await this.db.query(
      `INSERT INTO avisos_agenda (id, cuenta_id, cita_id, profesional_id, evento, para, inicio, detalle, referencia)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (referencia) WHERE referencia IS NOT NULL DO NOTHING`,
      [randomUUID(), fila.cuenta_id, fila.cita_id, fila.profesional_id, evento, para, fila.cita_inicio, detalle.slice(0, 300), clave],
    );
  }

  //*************************************************//
  //****  Apoyo                                  ****//
  //*************************************************//

  private async motivoPropuesta(
    cliente: { query: BaseDatos['query'] },
    fila: FilaCitaSolicitud,
    inicio: Date,
    fin: Date,
    ahora: Date,
  ): Promise<MotivoPropuestaInvalida | null> {
    const franjas = await cliente.query<{ dia_semana: number; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, hora_inicio::text, hora_fin::text FROM disponibilidad WHERE profesional_id = $1 AND cuenta_id = $2`,
      [fila.profesional_id, fila.cuenta_id],
    );
    const ocupadas = await cliente.query<{ inicio: Date; fin: Date }>(
      `SELECT inicio, fin FROM citas
       WHERE cuenta_id = $1 AND profesional_id = $2 AND id <> $3 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN}
         AND inicio < $5 AND fin > $4`,
      [fila.cuenta_id, fila.profesional_id, fila.cita_id, inicio, fin],
    );
    return validarPropuesta(
      { inicio, fin },
      ahora,
      franjas.rows.map(f => ({ diaSemana: f.dia_semana, horaInicio: f.hora_inicio.slice(0, 5), horaFin: f.hora_fin.slice(0, 5) })),
      ocupadas.rows.map(o => ({ inicio: new Date(o.inicio), fin: new Date(o.fin) })),
    );
  }

  /** Siguiente disponibilidad con los huecos de `casos-agenda` (14 días desde hoy en la zona del negocio). */
  private async calcularSugerencia(fila: FilaCitaSolicitud, ahora: Date): Promise<FranjaHoraria | null> {
    const inicio = new Date(fila.cita_inicio);
    const fin = new Date(fila.cita_fin);
    // `huecos` solo lee la cuenta del contexto: la respuesta puede venir de WhatsApp, sin sesión.
    const contexto = { cuentaId: fila.cuenta_id } as Contexto;
    const { huecos } = await this.agenda.huecos(contexto, {
      profesionalId: fila.profesional_id,
      desde: diaBogota(ahora),
      hasta: diaBogota(ahora, 14),
      duracionMinutos: duracionParaHuecos(inicio, fin),
    });
    return siguienteHueco(huecos, ahora, { inicio, fin });
  }

  private resultado(
    fila: FilaSolicitud,
    estado: EstadoConfirmacionProfesional,
    citaEstado: EstadoCita,
    aplicada: boolean,
    propuesta: PropuestaProfesional | null,
    sugerencia: FranjaHoraria | null,
  ): ResultadoRespuestaProfesional {
    return { solicitudId: fila.id, citaId: fila.cita_id, estado, citaEstado, aplicada, propuesta, sugerencia };
  }

  private propuestaDe(fila: FilaSolicitud): PropuestaProfesional | null {
    if (!fila.propuesta_inicio || !fila.propuesta_fin) return null;
    return {
      inicio: new Date(fila.propuesta_inicio).toISOString(),
      fin: new Date(fila.propuesta_fin).toISOString(),
      valida: fila.propuesta_valida === true,
      motivo: fila.propuesta_motivo,
    };
  }

  private sugerenciaDe(fila: FilaSolicitud): FranjaHoraria | null {
    if (!fila.sugerencia_inicio || !fila.sugerencia_fin) return null;
    return { inicio: new Date(fila.sugerencia_inicio).toISOString(), fin: new Date(fila.sugerencia_fin).toISOString() };
  }

  private vista(fila: FilaVista): SolicitudProfesionalVista {
    const esperando = (ESTADOS_ESPERANDO_PROFESIONAL as readonly string[]).includes(fila.estado);
    return {
      id: fila.id,
      citaId: fila.cita_id,
      profesionalId: fila.profesional_id,
      profesionalNombre: fila.profesional_nombre,
      clienteNombre: [this.cifrador.abrir(fila.nombres_cifrado), this.cifrador.abrir(fila.primer_apellido_cifrado)].filter(Boolean).join(' '),
      citaTipo: fila.cita_tipo,
      citaEstado: fila.cita_estado,
      citaInicio: new Date(fila.cita_inicio).toISOString(),
      citaFin: new Date(fila.cita_fin).toISOString(),
      estado: fila.estado,
      intentos: fila.intentos,
      maxIntentos: MAX_INTENTOS_PROFESIONAL,
      ultimoIntentoEn: fila.ultimo_intento_en ? new Date(fila.ultimo_intento_en).toISOString() : null,
      faltasCanal: esperando ? faltasCanal(this.opciones, fila.tiene_telefono) : [],
      propuesta: this.propuestaDe(fila),
      sugerencia: this.sugerenciaDe(fila),
      respondidaEn: fila.respondida_en ? new Date(fila.respondida_en).toISOString() : null,
      respondidaPorNombre: fila.respondida_por_nombre,
      canalRespuesta: fila.canal_respuesta,
      nota: fila.nota,
      escaladaEn: fila.escalada_en ? new Date(fila.escalada_en).toISOString() : null,
      creadoEn: new Date(fila.creado_en).toISOString(),
    };
  }

  private leerFiltro(valor: unknown): FiltroConfirmacionProfesional {
    if (valor === undefined || valor === '') return 'esperando';
    if (typeof valor === 'string' && (FILTROS_CONFIRMACION_PROFESIONAL as readonly string[]).includes(valor)) {
      return valor as FiltroConfirmacionProfesional;
    }
    throw new ErrorValidacion('Filtro no permitido.', [{ campo: 'filtro', mensaje: `Usa: ${FILTROS_CONFIRMACION_PROFESIONAL.join(', ')}.` }]);
  }

  private leerNota(valor: unknown): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || valor.trim().length > 300) {
      throw new ErrorValidacion('Revisa la nota.', [{ campo: 'nota', mensaje: 'Hasta 300 caracteres.' }]);
    }
    return valor.trim() || null;
  }

  private leerInstante(valor: unknown, campo: string, obligatorio: boolean): Date | null {
    if ((valor === undefined || valor === null || valor === '') && !obligatorio) return null;
    const fecha = typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(valor) ? new Date(valor) : null;
    if (!fecha || Number.isNaN(fecha.getTime())) {
      throw new ErrorValidacion('Indica la hora que propone.', [{ campo, mensaje: 'Fecha y hora ISO 8601 (AAAA-MM-DDTHH:MM con zona).' }]);
    }
    return fecha;
  }

  private leerIdExterno(valor: unknown, campo: string): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || valor.length > 200) {
      throw new ErrorValidacion('Identificador no válido.', [{ campo, mensaje: 'Texto de hasta 200 caracteres.' }]);
    }
    return valor;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }
}

interface FilaVista extends FilaSolicitud {
  respondida_en: Date | null;
  canal_respuesta: CanalRespuestaProfesional | null;
  nota: string | null;
  escalada_en: Date | null;
  creado_en: Date;
  cita_estado: EstadoCita;
  cita_inicio: Date;
  cita_fin: Date;
  cita_tipo: TipoCita;
  profesional_nombre: string;
  tiene_telefono: boolean;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  respondida_por_nombre: string | null;
}
