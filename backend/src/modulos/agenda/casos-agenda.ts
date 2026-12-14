import { ZONA_HORARIA, inicioDiaEnZona, instanteEnZona } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  ESTADOS_CITA,
  ValidadorCita,
  abonoSegunPagos,
  type AbonoCita,
  type CanalCreacionCita,
  type CitaVista,
  type DisponibilidadVista,
  type ProfesionalVista,
  type EstadoCita,
  type HuecoVista,
  type Lista,
  type ReprogramarCita,
  type ResultadoValidacionCita,
  type SexoGenero,
  type TipoCita,
  type TipoDocumento,
  FRANJAS_POR_DIA,
} from '../../comun/contratos';
import { CalendarioZona } from '../../agenda/calendario';
import { GeneradorHuecos } from '../../agenda/generador-huecos';
import { CLAVE_LLENAR_DESDE, esHoraLlenarDesde, llenarDesdeDe } from '../../agenda/llenar-desde';
import { MaquinaCitas, SQL_ESTADOS_CITA_QUE_NO_OCUPAN } from '../../agenda/maquina-citas';
import { avisoBloqueo, avisoJornada, validarAgenda } from '../../agenda/validador-agenda';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { dependenciasEnPalabras } from '../../nucleo/dependencias-borrado';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { armarPagina, condicionCursor, decodificarCursor } from '../cursor';
import { ambitoDeRuta, exigirVisible, filtroPropios } from '../../nucleo/ambito-propios';
import { exigirCuenta, limiteDe } from '../exigir';
import { exigirAgendaQueAdministra } from './agendas-que-administra';

/**
 * Columnas de `citas` que arman la vista; una sola lista para todas las
 * lecturas. Las llamadas ligadas a la cita se cuentan aquí, aparte de
 * `intentos_confirmacion`, que es el contador que libera el cupo.
 */
const COLUMNAS_CITA = `id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado, intentos_confirmacion,
  creada_por, canal_creacion,
  (SELECT count(*) FROM interacciones i
    WHERE i.cita_id = citas.id AND i.tipo = 'llamada_saliente' AND i.resultado = 'no_contesto')::int AS llamadas_sin_respuesta,
  (SELECT max(i.creado_en) FROM interacciones i
    WHERE i.cita_id = citas.id AND i.resultado IN ('contesto', 'agendo')) AS ultima_llamada_contestada_en`;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Una consulta sobre la conexión normal o sobre la de una transacción. La
 * validación de agenda corre en las dos: dentro de la transacción al escribir
 * (después del candado) y fuera al validar sin guardar.
 */
type Consulta = (texto: string, params: unknown[]) => Promise<{ rows: unknown[] }>;

/**
 * Profesionales a los que se limita la lectura de citas de quien pregunta, o
 * `null` si ve la agenda de todos (respuesta 4.17; ámbito «propios» de
 * `rol_permisos`).
 *
 * Se limita solo a quien tiene el rol de negocio PROFESIONAL y ningún otro
 * rol que le dé `cita:leer` (por ejemplo ADMIN o RECEPCIÓN, con ámbito
 * «todos»). Son las columnas de la agenda (horario, bloqueos, huecos): la
 * asesora (ASESOR, `cita:leer` «propios») ve las de todos para agendar, pero
 * de las citas solo las suyas (`ambito-propios.ts`: la lista, los contadores y
 * cualquier cambio; en el calendario, las ajenas son un hueco ocupado sin
 * cliente ni motivo). El rol de plataforma admin/owner ve todo.
 *
 * Exportada para que el calendario (`casos-calendario.ts`) aplique la misma regla.
 */
export async function profesionalesPropios(db: Pick<BaseDatos, 'query'>, contexto: Contexto): Promise<string[] | null> {
  if (contexto.rol.nombre !== 'user') return null;
  const roles = await db.query<{ amplio: boolean | null; profesional: boolean | null }>(
    `SELECT bool_or(rp.ambito = 'todos' OR r.codigo <> 'PROFESIONAL') AS amplio,
            bool_or(r.codigo = 'PROFESIONAL') AS profesional
       FROM usuario_roles ur
       JOIN roles r ON r.id = ur.rol_id
       JOIN rol_permisos rp ON rp.rol_id = ur.rol_id AND rp.permiso_codigo = 'cita:leer'
      WHERE ur.usuario_id = $1`,
    [contexto.actor.id],
  );
  const fila = roles.rows[0];
  if (!fila?.profesional || fila.amplio) return null;
  const propios = await db.query<{ id: string }>(
    `SELECT id FROM profesionales WHERE usuario_id = $1 AND cuenta_id = $2`,
    [contexto.actor.id, contexto.cuentaId],
  );
  return propios.rows.map(f => f.id);
}

/**
 * Una validación de agenda que no pasa se responde como 422, con el mensaje
 * para la persona. El cruce con otra cita (el profesional ya está ocupado)
 * es una regla de negocio (`regla_negocio`, «Ese horario ya está ocupado»):
 * el panel y quien llame a la API lo distinguen de un dato mal escrito. Lo
 * único que queda como `validacion` es un tramo imposible (fin antes del
 * inicio, o una cita que pasa de un día a otro).
 */
function exigirValida(resultado: ResultadoValidacionCita): void {
  if (resultado.valida) return;
  const mensaje = resultado.mensaje ?? 'Revisa la hora de la cita.';
  if (resultado.motivo === 'cruce_cita') {
    throw new ErrorReglaNegocio('Ese horario ya está ocupado.', [{ campo: 'inicio', mensaje }]);
  }
  throw new ErrorValidacion(mensaje, [{ campo: 'fin', mensaje }]);
}

/** Instante ISO 8601 normalizado, o null si no lo es. */
function instante(valor: unknown): string | null {
  if (typeof valor !== 'string' || Number.isNaN(Date.parse(valor))) return null;
  return new Date(valor).toISOString();
}

/** Inicio y fin válidos, con el fin después del inicio; si no, 422 con el campo. */
function leerTramo(origen: Record<string, unknown>): { inicio: string; fin: string } {
  const inicio = instante(origen.inicio);
  const fin = instante(origen.fin);
  const detalles: { campo: string; mensaje: string }[] = [];
  if (!inicio) detalles.push({ campo: 'inicio', mensaje: 'Fecha y hora en ISO 8601.' });
  if (!fin) detalles.push({ campo: 'fin', mensaje: 'Fecha y hora en ISO 8601.' });
  if (inicio && fin && fin <= inicio) detalles.push({ campo: 'fin', mensaje: 'La hora de fin debe ser posterior al inicio.' });
  if (!inicio || !fin || detalles.length > 0) throw new ErrorValidacion('Revisa la hora de la cita.', detalles);
  return { inicio, fin };
}

function objetoDe(cuerpo: unknown): Record<string, unknown> {
  return cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
}

/** Cuerpo de `POST agenda/citas/validar` (`EntradaValidacionCita`). */
function leerEntradaValidacion(cuerpo: unknown): { profesionalId: string; inicio: string; fin: string; citaId?: string } {
  const origen = objetoDe(cuerpo);
  if (typeof origen.profesionalId !== 'string' || !ES_UUID.test(origen.profesionalId)) {
    throw new ErrorValidacion('Revisa la cita.', [{ campo: 'profesionalId', mensaje: 'Identificador no válido.' }]);
  }
  if (origen.citaId !== undefined && origen.citaId !== null && (typeof origen.citaId !== 'string' || !ES_UUID.test(origen.citaId))) {
    throw new ErrorValidacion('Revisa la cita.', [{ campo: 'citaId', mensaje: 'Identificador no válido.' }]);
  }
  const tramo = leerTramo(origen);
  return {
    profesionalId: origen.profesionalId,
    ...tramo,
    ...(typeof origen.citaId === 'string' ? { citaId: origen.citaId } : {}),
  };
}

/** Cuerpo de `PATCH agenda/citas/:id` (`ReprogramarCita`). */
function leerReprogramacion(cuerpo: unknown): ReprogramarCita {
  const origen = objetoDe(cuerpo);
  const profesionalId = origen.profesionalId;
  if (profesionalId !== undefined && profesionalId !== null && (typeof profesionalId !== 'string' || !ES_UUID.test(profesionalId))) {
    throw new ErrorValidacion('Revisa la cita.', [{ campo: 'profesionalId', mensaje: 'Identificador no válido.' }]);
  }
  const tramo = leerTramo(origen);
  return typeof profesionalId === 'string' ? { ...tramo, profesionalId } : tramo;
}

@Injectable()
export class CasosAgenda {
  private readonly maquina = new MaquinaCitas();
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
  ) {}

  async listarProfesionales(contexto: Contexto): Promise<Lista<ProfesionalVista>> {
    const cuentaId = exigirCuenta(contexto);
    const profesionales = await this.db.query<{
      id: string; usuario_id: string; nombre_visible: string; registro_profesional: string | null; especialidades: string[]; es_referente: boolean; preferencias_agenda: unknown;
    }>(`SELECT id, usuario_id, nombre_visible, registro_profesional, especialidades, es_referente, preferencias_agenda FROM profesionales WHERE cuenta_id = $1 ORDER BY nombre_visible`, [cuentaId]);
    const franjas = await this.db.query<{ id: string; profesional_id: string; dia_semana: number; hora_inicio: string; hora_fin: string; tipo: DisponibilidadVista['tipo'] }>(
      `SELECT id, profesional_id, dia_semana, hora_inicio::text, hora_fin::text, tipo FROM disponibilidad WHERE cuenta_id = $1`,
      [cuentaId],
    );
    return {
      items: profesionales.rows.map((fila) => ({
        id: fila.id,
        usuarioId: fila.usuario_id,
        nombreVisible: fila.nombre_visible,
        registroProfesional: fila.registro_profesional,
        especialidades: fila.especialidades,
        esReferente: fila.es_referente,
        preferencias: { llenarDesde: llenarDesdeDe(fila.preferencias_agenda) },
        disponibilidad: franjas.rows
          .filter((franja) => franja.profesional_id === fila.id)
          .map((franja) => ({
            id: franja.id,
            profesionalId: franja.profesional_id,
            diaSemana: franja.dia_semana,
            horaInicio: franja.hora_inicio.slice(0, 5),
            horaFin: franja.hora_fin.slice(0, 5),
            tipo: franja.tipo,
          })),
      })),
      siguienteCursor: null,
    };
  }

  async crearProfesional(contexto: Contexto, cuerpo: unknown): Promise<ProfesionalVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const usuarioId = typeof origen.usuarioId === 'string' ? origen.usuarioId : '';
    const nombreVisible = typeof origen.nombreVisible === 'string' ? origen.nombreVisible.trim() : '';
    if (!usuarioId) throw new ErrorValidacion('Revisa el profesional.', [{ campo: 'usuarioId', mensaje: 'Campo obligatorio.' }]);
    if (nombreVisible.length < 3) throw new ErrorValidacion('Revisa el profesional.', [{ campo: 'nombreVisible', mensaje: 'Entre 3 y 200 caracteres.' }]);
    const usuario = await this.db.query(`SELECT id FROM usuarios WHERE id = $1 AND rol = 'user' AND cuenta_id = $2 AND estado = 'activo'`, [usuarioId, cuentaId]);
    if ((usuario.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('El profesional debe ser un usuario activo del negocio.');
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible, registro_profesional, especialidades, es_referente) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, cuentaId, usuarioId, nombreVisible, this.texto(origen.registroProfesional), Array.isArray(origen.especialidades) ? origen.especialidades.map(String) : [], origen.esReferente === true],
    );
    const lista = await this.listarProfesionales(contexto);
    const creado = lista.items.find((item) => item.id === id);
    if (!creado) throw new ErrorNoEncontrado();
    return creado;
  }

  async agregarDisponibilidad(contexto: Contexto, cuerpo: unknown): Promise<DisponibilidadVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const profesionalId = typeof origen.profesionalId === 'string' ? origen.profesionalId : '';
    const dia = Number(origen.diaSemana);
    const horaInicio = typeof origen.horaInicio === 'string' ? origen.horaInicio : '';
    const horaFin = typeof origen.horaFin === 'string' ? origen.horaFin : '';
    const tipo = origen.tipo === 'maraton' || origen.tipo === 'eventualidad' ? origen.tipo : 'habitual';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(horaInicio) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(horaFin) || horaFin <= horaInicio) {
      throw new ErrorValidacion('Revisa la franja.', [{ campo: 'horaFin', mensaje: 'Usa HH:MM y una hora de fin posterior.' }]);
    }
    if (!Number.isInteger(dia) || dia < 0 || dia > 6) throw new ErrorValidacion('Revisa la franja.', [{ campo: 'diaSemana', mensaje: '0 es domingo y 6 es sábado.' }]);
    const existe = await this.db.query(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [profesionalId, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, cuentaId, profesionalId, dia, horaInicio, horaFin, tipo],
    );
    return { id, profesionalId, diaSemana: dia, horaInicio, horaFin, tipo };
  }

  /**
   * reemplaza la jornada semanal HABITUAL de un profesional (lo que dice «Agenda › Horario de los
   * profesionales»): `{ dias: [{ diaSemana, horaInicio, horaFin }] }`, hasta {@link FRANJAS_POR_DIA} franjas por día
   * (mañana, tarde, un turno partido…) sin pisarse entre sí; vacía, sin horario cargado. Las maratones y eventualidades no se tocan. La Agenda de la IA lo usa para «solo cuando atiende alguno de sus
   * profesionales». Con ámbito «propios» (el rol profesional), solo el suyo: otro, 403.
   *
   * `llenarDesde` (opcional): «llenar el día desde» (`HH:MM`); `null` o vacío lo quita; sin el campo, no cambia. Va en
   * `profesionales.preferencias_agenda` (`agenda/llenar-desde.ts`).
   */
  async reemplazarJornada(contexto: Contexto, profesionalId: string, cuerpo: unknown): Promise<Lista<DisponibilidadVista>> {
    const cuentaId = exigirCuenta(contexto);
    const existe = await this.db.query(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [profesionalId, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    await exigirAgendaQueAdministra(this.db, contexto, profesionalId, 'Solo puedes cambiar tu propio horario.');
    const crudos = this.objeto(cuerpo).dias;
    const maximo = FRANJAS_POR_DIA * 7;
    if (!Array.isArray(crudos) || crudos.length > maximo) throw new ErrorValidacion('Revisa el horario.', [{ campo: 'dias', mensaje: `Una lista de hasta ${maximo} franjas.` }]);
    const hora = /^([01]\d|2[0-3]):[0-5]\d$/;
    const detalles: { campo: string; mensaje: string }[] = [];
    const dias = crudos.map((c, i) => {
      const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
      const dia = Number(o.diaSemana);
      const inicio = typeof o.horaInicio === 'string' ? o.horaInicio : '';
      const fin = typeof o.horaFin === 'string' ? o.horaFin : '';
      if (!Number.isInteger(dia) || dia < 0 || dia > 6) detalles.push({ campo: `dias[${i}].diaSemana`, mensaje: '0 es domingo y 6 es sábado.' });
      if (!hora.test(inicio) || !hora.test(fin) || fin <= inicio) detalles.push({ campo: `dias[${i}].horaFin`, mensaje: 'Usa HH:MM y una hora de fin posterior.' });
      return { dia, inicio, fin };
    });
    for (let d = 0; d <= 6; d++) {
      const delDia = dias.filter(x => x.dia === d).sort((a, b) => a.inicio.localeCompare(b.inicio));
      if (delDia.length > FRANJAS_POR_DIA) detalles.push({ campo: 'dias', mensaje: `Hasta ${FRANJAS_POR_DIA} franjas por día.` });
      // Tocarse en el borde vale (8:00–13:00 y 13:00–18:00); pisarse no.
      if (delDia.some((x, i) => i > 0 && x.inicio < delDia[i - 1]!.fin)) detalles.push({ campo: 'dias', mensaje: 'Dos franjas del mismo día no se pueden pisar.' });
    }
    const llenarCrudo = this.objeto(cuerpo).llenarDesde;
    const cambiaLlenar = llenarCrudo !== undefined;
    const llenarDesde = llenarCrudo === null || llenarCrudo === '' ? null : llenarCrudo;
    if (cambiaLlenar && llenarDesde !== null && !esHoraLlenarDesde(llenarDesde)) detalles.push({ campo: 'llenarDesde', mensaje: 'Usa HH:MM o déjalo vacío.' });
    if (detalles.length) throw new ErrorValidacion('Revisa el horario.', detalles);
    const antes = await this.listarDisponibilidad(contexto, profesionalId);
    const llenarAntes = llenarDesdeDe(
      (await this.db.query<{ preferencias_agenda: unknown }>(`SELECT preferencias_agenda FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [profesionalId, cuentaId])).rows[0]
        ?.preferencias_agenda,
    );
    await this.db.transaccion(async clienteBd => {
      if (cambiaLlenar) {
        await clienteBd.query(
          `UPDATE profesionales
              SET preferencias_agenda = CASE WHEN $3::text IS NULL THEN coalesce(preferencias_agenda, '{}'::jsonb) - $4::text
                                             ELSE coalesce(preferencias_agenda, '{}'::jsonb) || jsonb_build_object($4::text, $3::text) END
            WHERE id = $1 AND cuenta_id = $2`,
          [profesionalId, cuentaId, llenarDesde, CLAVE_LLENAR_DESDE],
        );
      }
      await clienteBd.query(`DELETE FROM disponibilidad WHERE cuenta_id = $1 AND profesional_id = $2 AND tipo = 'habitual'`, [cuentaId, profesionalId]);
      for (const d of dias) {
        await clienteBd.query(
          `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo) VALUES ($1,$2,$3,$4,$5,$6,'habitual')`,
          [randomUUID(), cuentaId, profesionalId, d.dia, d.inicio, d.fin],
        );
      }
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'jornada_profesional_cambiada',
      recurso: 'profesional',
      recursoId: profesionalId,
      antes: { dias: antes.items.filter(f => f.tipo === 'habitual').map(f => ({ diaSemana: f.diaSemana, horaInicio: f.horaInicio, horaFin: f.horaFin })), llenarDesde: llenarAntes },
      despues: {
        dias: dias.map(d => ({ diaSemana: d.dia, horaInicio: d.inicio, horaFin: d.fin })),
        llenarDesde: cambiaLlenar ? (llenarDesde as string | null) : llenarAntes,
        origen: 'panel',
      },
      solicitudId: contexto.solicitudId,
    });
    return this.listarDisponibilidad(contexto, profesionalId);
  }

  /**
   * Jornada semanal configurada para un profesional.
   *
   * La agenda la usa para saber qué días no se atiende. Sin este dato, un
   * domingo de descanso y un lunes con todo ocupado se pintaban igual —una
   * columna vacía—, y recepción no podía saber si ofrecer otra hora ese mismo
   * día u otro día distinto.
   */
  async listarDisponibilidad(contexto: Contexto, profesionalId: string): Promise<Lista<DisponibilidadVista>> {
    const cuentaId = exigirCuenta(contexto);
    const existe = await this.db.query(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [profesionalId, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    const filas = await this.db.query<{ id: string; dia_semana: number; hora_inicio: string; hora_fin: string; tipo: DisponibilidadVista['tipo'] }>(
      `SELECT id, dia_semana, hora_inicio::text, hora_fin::text, tipo
       FROM disponibilidad WHERE profesional_id = $1 AND cuenta_id = $2
       ORDER BY dia_semana, hora_inicio`,
      [profesionalId, cuentaId],
    );
    return {
      items: filas.rows.map((fila) => ({
        id: fila.id,
        profesionalId,
        diaSemana: fila.dia_semana,
        // `hora_inicio::text` llega como «09:00:00»; la vista usa HH:MM.
        horaInicio: fila.hora_inicio.slice(0, 5),
        horaFin: fila.hora_fin.slice(0, 5),
        tipo: fila.tipo,
      })),
      // La jornada de un profesional son unas pocas franjas: se devuelven
      // todas de una vez, sin paginar.
      siguienteCursor: null,
    };
  }

  async huecos(contexto: Contexto, query: Record<string, unknown>): Promise<{ huecos: HuecoVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const profesionalId = typeof query.profesionalId === 'string' ? query.profesionalId : '';
    const desde = typeof query.desde === 'string' ? query.desde : '';
    const hasta = typeof query.hasta === 'string' ? query.hasta : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta) || hasta < desde) {
      throw new ErrorValidacion('Revisa el rango.', [{ campo: 'desde', mensaje: 'Usa AAAA-MM-DD y un hasta posterior.' }]);
    }
    const dias = (Date.parse(hasta) - Date.parse(desde)) / 86_400_000;
    if (dias > 14) throw new ErrorValidacion('El rango máximo es de 14 días.', [{ campo: 'hasta', mensaje: 'Máximo 14 días.' }]);
    // Duración del hueco. Antes solo se aceptaban 20, 30 y 60 minutos, y eso
    // dejaba fuera servicios reales del negocio: un avanzado de 45 o una
    // sesión larga de 90 no se podían agendar con su duración verdadera, así
    // que se agendaban «de 60» y la agenda mentía sobre la ocupación.
    //
    // Ahora se admite cualquier múltiplo de 5 entre 10 minutos y 4 horas. El
    // múltiplo evita horarios como las 9:07, el mínimo evita huecos que no dan
    // para atender a nadie, y el máximo evita que un error de tecleo (600 en
    // vez de 60) bloquee el día entero del profesional.
    const duracion = query.duracionMinutos === undefined ? 30 : Number(query.duracionMinutos);
    const duracionValida =
      Number.isInteger(duracion) && duracion >= 10 && duracion <= 240 && duracion % 5 === 0;
    if (!duracionValida) {
      throw new ErrorValidacion('Duración no permitida.', [
        {
          campo: 'duracionMinutos',
          mensaje: 'Entre 10 y 240 minutos, en múltiplos de 5.',
        },
      ]);
    }
    const profesional = await this.db.query<{ preferencias_agenda: unknown }>(
      `SELECT preferencias_agenda FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
      [profesionalId, cuentaId],
    );
    const prefs = profesional.rows[0];
    if (!prefs) throw new ErrorNoEncontrado();
    const franjas = await this.db.query<{ dia_semana: number; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, hora_inicio::text, hora_fin::text FROM disponibilidad WHERE profesional_id = $1 AND cuenta_id = $2`,
      [profesionalId, cuentaId],
    );
    const ocupadas = await this.db.query<{ inicio: Date; fin: Date }>(
      `SELECT inicio, fin FROM citas WHERE cuenta_id = $1 AND profesional_id = $2 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN} AND inicio < $4 AND fin > $3`,
      [cuentaId, profesionalId, inicioDiaEnZona(desde), instanteEnZona(hasta, '23:59:59')],
    );
    const generador = new GeneradorHuecos(new CalendarioZona(ZONA_HORARIA));
    return {
      huecos: generador.generar({
        desde,
        hasta,
        duracionMinutos: duracion,
        llenarDesde: llenarDesdeDe(prefs.preferencias_agenda),
        franjas: franjas.rows.map((fila) => ({ diaSemana: fila.dia_semana, horaInicio: fila.hora_inicio.slice(0, 5), horaFin: fila.hora_fin.slice(0, 5) })),
        ocupadas: ocupadas.rows.map((fila) => ({ inicio: fila.inicio, fin: fila.fin })),
      }),
    };
  }

  async listarCitas(contexto: Contexto, desde: unknown, hasta: unknown): Promise<Lista<CitaVista>> {
    const cuentaId = exigirCuenta(contexto);
    const inicio = typeof desde === 'string' && Date.parse(desde) ? new Date(desde) : new Date(Date.now() - 86_400_000);
    const fin = typeof hasta === 'string' && Date.parse(hasta) ? new Date(hasta) : new Date(Date.now() + 14 * 86_400_000);
    // Ámbito «propios» de `cita:leer` (`ambito-propios.ts`): el profesional, su agenda; la asesora, las que agendó
    // o las de sus clientes.
    const ambito = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const consulta = await this.db.query<FilaCita>(
      `SELECT ${COLUMNAS_CITA} FROM citas WHERE cuenta_id = $1 AND inicio < $3 AND fin > $2${filtroPropios('cita', ambito, 'citas', '$1', '$4::uuid')} ORDER BY inicio`,
      [cuentaId, inicio, fin, contexto.actor.id],
    );
    return { items: consulta.rows.map((fila) => this.cita(fila)), siguienteCursor: null };
  }

  /**
   * Las citas de un cliente, para su ficha en Clientes (`GET /clientes/:id/citas`). Quien llama ya comprobó que la
   * persona ve a ese cliente; aquí se aplica además el ámbito de las citas, como en `listarCitas`.
   */
  async citasDeCliente(contexto: Contexto, clienteId: string): Promise<Lista<CitaVista>> {
    const cuentaId = exigirCuenta(contexto);
    const ambito = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const consulta = await this.db.query<FilaCita>(
      `SELECT ${COLUMNAS_CITA} FROM citas WHERE cuenta_id = $1 AND cliente_id = $2${filtroPropios('cita', ambito, 'citas', '$1', '$3::uuid')} ORDER BY inicio DESC LIMIT 200`,
      [cuentaId, clienteId, contexto.actor.id],
    );
    return { items: consulta.rows.map((fila) => this.cita(fila)), siguienteCursor: null };
  }

  /**
   * La misma comprobación que al agendar, sin guardar nada
   * (`POST agenda/citas/validar`). El diálogo de «Agendar cita» la usa
   * mientras se elige la duración: antes recorría huecos de 10 en 10 minutos
   * y podía quedarse hasta 9 minutos corto.
   *
   * Un cuerpo mal formado no es «no válida»: es un 422 de validación, como
   * al crear.
   */
  /**
   * «Validar sin guardar» del diálogo de agendar y de reprogramar. Si cabe y
   * el tramo cae fuera del horario del profesional (su jornada de
   * «Agenda › Horario de los profesionales») o en un bloqueo de su agenda
   * (vacaciones, congreso, almuerzo…), la respuesta lleva `aviso`: ninguno de
   * los dos impide agendar a mano, pero quien agenda lo ve antes de guardar.
   */
  async validarCita(contexto: Contexto, cuerpo: unknown): Promise<ResultadoValidacionCita> {
    const cuentaId = exigirCuenta(contexto);
    const entrada = leerEntradaValidacion(cuerpo);
    const resultado = await this.validarContra((texto, params) => this.db.query(texto, params), cuentaId, entrada);
    if (!resultado.valida) return resultado;
    const inicio = new Date(entrada.inicio);
    const fin = new Date(entrada.fin);
    const bloqueos = await this.db.query<{
      clase: 'puntual' | 'semanal';
      inicio: Date | null;
      fin: Date | null;
      dia_semana: number | null;
      hora_inicio: string | null;
      hora_fin: string | null;
      tipo: string;
    }>(
      `SELECT clase, inicio, fin, dia_semana, hora_inicio::text, hora_fin::text, tipo
         FROM bloqueos_profesional
        WHERE cuenta_id = $1 AND profesional_id = $2
          AND (clase = 'semanal' OR (inicio < $4 AND fin > $3))`,
      [cuentaId, entrada.profesionalId, inicio, fin],
    );
    const profesional = await this.db.query<{ nombre_visible: string }>(
      `SELECT nombre_visible FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
      [entrada.profesionalId, cuentaId],
    );
    const franjas = await this.db.query<{ dia_semana: number; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, hora_inicio::text, hora_fin::text FROM disponibilidad WHERE cuenta_id = $1 AND profesional_id = $2`,
      [cuentaId, entrada.profesionalId],
    );
    const fueraDeJornada = avisoJornada(
      inicio,
      fin,
      franjas.rows.map(f => ({ diaSemana: Number(f.dia_semana), horaInicio: f.hora_inicio.slice(0, 5), horaFin: f.hora_fin.slice(0, 5) })),
      profesional.rows[0]?.nombre_visible ?? '',
    );
    const enBloqueo = avisoBloqueo(
      inicio,
      fin,
      bloqueos.rows.map(b => ({
        clase: b.clase,
        inicio: b.inicio ? new Date(b.inicio) : null,
        fin: b.fin ? new Date(b.fin) : null,
        diaSemana: b.dia_semana === null ? null : Number(b.dia_semana),
        horaInicio: b.hora_inicio,
        horaFin: b.hora_fin,
        tipo: b.tipo,
      })),
    );
    // Con los dos, el «se puede agendar igual» se dice una vez, al final.
    const cola = ' Se puede agendar igual: confírmalo con el profesional.';
    const aviso = fueraDeJornada && enBloqueo ? `${fueraDeJornada.replace(cola, '')} ${enBloqueo}` : (fueraDeJornada ?? enBloqueo ?? '');
    return aviso ? { ...resultado, aviso } : resultado;
  }

  /**
   * Mueve una cita a otra hora y, si se pide, a otro profesional
   * (AGENDA-CALENDARIO, punto 8; respuesta 4.18).
   *
   * - Solo citas vivas que no han ocurrido: `propuesta` o `confirmada_local`.
   *   Una atendida, cancelada o liberada no se mueve (para volver a agendar
   *   está la transición de siempre).
   * - Se valida igual que al crear (solo el cruce con otra cita del
   *   profesional, sin contar la propia; la jornada y sus bloqueos no
   *   impiden moverla) y la capacidad del día si
   *   cambia de día, con el candado sobre el profesional de destino.
   * - El estado no cambia y no se toca la confirmación del profesional
   * ni los recordatorios: recepción recibe el aviso
   *   «cita_reagendada» que escribe el disparador de la 045 y decide si vuelve
   *   a confirmar. Si mover una cita confirmada debe devolverla a «por
   *   confirmar» está por decidir .
   */
  async reprogramarCita(contexto: Contexto, citaId: string, cuerpo: unknown): Promise<CitaVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const pedido = leerReprogramacion(cuerpo);
    if (Date.parse(pedido.inicio) <= Date.now()) {
      throw new ErrorValidacion('Revisa la nueva hora.', [{ campo: 'inicio', mensaje: 'No se puede mover una cita a una hora que ya pasó.' }]);
    }

    const resultado = await this.db.transaccion(async (clienteBd) => {
      const consulta = (texto: string, params: unknown[]) => clienteBd.query(texto, params);
      const actual = await clienteBd.query<{
        profesional_id: string;
        inicio: Date;
        fin: Date;
        estado: EstadoCita;
        es_demo: boolean;
      }>(
        `SELECT c.profesional_id, c.inicio, c.fin, c.estado, c.es_demo
         FROM citas c WHERE c.id = $1 AND c.cuenta_id = $2 FOR UPDATE`,
        [citaId, cuentaId],
      );
      const fila = actual.rows[0];
      if (!fila) throw new ErrorNoEncontrado('No encontramos esa cita.');
      if (fila.estado !== 'propuesta' && fila.estado !== 'confirmada_local') {
        throw new ErrorReglaNegocio('Solo se mueve una cita por confirmar o confirmada: esta ya se atendió, se canceló o se liberó.');
      }
      const profesionalId = pedido.profesionalId ?? fila.profesional_id;
      if (profesionalId !== fila.profesional_id) {
        const destino = await clienteBd.query<{ es_demo: boolean }>(
          `SELECT es_demo FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
          [profesionalId, cuentaId],
        );
        const profesional = destino.rows[0];
        if (!profesional) throw new ErrorNoEncontrado('No encontramos el profesional.');
        // Misma regla que al crear: una cita no mezcla demostración y realidad.
        if (profesional.es_demo !== fila.es_demo) {
          throw new ErrorReglaNegocio('No se mezclan datos de demostración con datos reales.', [
            { campo: 'profesionalId', mensaje: 'No se mezclan datos de demostración con datos reales.' },
          ]);
        }
      }
      await clienteBd.query(`SELECT id FROM profesionales WHERE id = $1 FOR UPDATE`, [profesionalId]);

      // Capacidad del día (la misma de `crearCita`), solo si cambia de día: en
      // el mismo día la cita ya estaba contada.
      const conteo = await clienteBd.query<{ mismo_dia: boolean; total: string; tope: number | null }>(
        `SELECT ($2::timestamptz AT TIME ZONE '${ZONA_HORARIA}')::date = ($3::timestamptz AT TIME ZONE '${ZONA_HORARIA}')::date AS mismo_dia,
                (SELECT count(*)::text FROM citas
                  WHERE cuenta_id = $1 AND id <> $5 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN} AND es_demo = $4
                    AND (inicio AT TIME ZONE '${ZONA_HORARIA}')::date = ($3::timestamptz AT TIME ZONE '${ZONA_HORARIA}')::date) AS total,
                (SELECT capacidad_dia FROM ajustes_cuenta WHERE cuenta_id = $1) AS tope`,
        [cuentaId, fila.inicio, pedido.inicio, fila.es_demo, citaId],
      );
      const capacidad = conteo.rows[0];
      if (capacidad && !capacidad.mismo_dia && Number(capacidad.total) >= (capacidad.tope ?? 40)) {
        throw new ErrorReglaNegocio('Ese día ya está en la capacidad configurada. El caso queda para una persona, no se agenda solo.');
      }

      exigirValida(
        await this.validarContra(consulta, cuentaId, { profesionalId, inicio: pedido.inicio, fin: pedido.fin, citaId }),
      );
      await clienteBd.query(
        `UPDATE citas SET inicio = $3, fin = $4, profesional_id = $5, nota_bloqueo = NULL, nota_bloqueo_en = NULL WHERE id = $1 AND cuenta_id = $2`,
        [citaId, cuentaId, pedido.inicio, pedido.fin, profesionalId],
      );
      return {
        antes: { inicio: new Date(fila.inicio).toISOString(), fin: new Date(fila.fin).toISOString(), profesionalId: fila.profesional_id },
        despues: { inicio: pedido.inicio, fin: pedido.fin, profesionalId },
      };
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cita_reprogramada',
      recurso: 'cita',
      recursoId: citaId,
      solicitudId: contexto.solicitudId,
      antes: resultado.antes,
      despues: resultado.despues,
    });
    return this.unaCita(cuentaId, citaId);
  }

  /**
   * Lee de la base lo que necesita `validarAgenda` (las otras citas vivas del
   * profesional que tocan ese tramo) y valida. `consulta` es la conexión de
   * la transacción cuando se va a escribir (para ver lo que ya bloqueó el
   * candado) o la normal al validar sin guardar.
   */
  private async validarContra(
    consulta: Consulta,
    cuentaId: string,
    entrada: { profesionalId: string; inicio: string; fin: string; citaId?: string },
  ): Promise<ResultadoValidacionCita> {
    const inicio = new Date(entrada.inicio);
    const fin = new Date(entrada.fin);
    const profesionales = (await consulta(`SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [
      entrada.profesionalId,
      cuentaId,
    ])).rows;
    if (profesionales.length === 0) throw new ErrorNoEncontrado('No encontramos el profesional.');
    const citas = (await consulta(
      `SELECT id, inicio, fin FROM citas
        WHERE cuenta_id = $1 AND profesional_id = $2 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN}
          AND inicio < $4 AND fin > $3`,
      [cuentaId, entrada.profesionalId, inicio, fin],
    )).rows as { id: string; inicio: Date; fin: Date }[];
    // Solo las otras citas: ni la jornada (`disponibilidad`), ni los bloqueos
    // del profesional (`bloqueos_profesional`), ni `agenda_ia_bloqueos` ni festivos. A mano solo se impide agendar a un
    // profesional que ya está ocupado (ver
    // `validador-agenda.ts`).
    return validarAgenda({
      inicio,
      fin,
      citaId: entrada.citaId ?? null,
      citas: citas.map(c => ({ id: c.id, inicio: new Date(c.inicio), fin: new Date(c.fin) })),
    });
  }

  async crearCita(contexto: Contexto, cuerpo: unknown): Promise<CitaVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorCita().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa la cita.', validado.detalles);
    const pedido = validado.valor;
    // Se agenda a un cliente que se ve con Clientes o con la Agenda (`ambito-propios.ts`); otra: 404.
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', pedido.clienteId, ['cliente:leer', 'cita:leer']);
    const cliente = await this.db.query<{ documento_cifrado: string | null; es_demo: boolean }>(`SELECT documento_cifrado, es_demo FROM clientes WHERE id = $1 AND cuenta_id = $2`, [pedido.clienteId, cuentaId]);
    if (!cliente.rows[0]) throw new ErrorNoEncontrado('No encontramos el cliente.');
    if (!cliente.rows[0].documento_cifrado) throw new ErrorReglaNegocio('Para agendar hace falta la cédula en la ficha.', [{ campo: 'documento', mensaje: 'La cédula es obligatoria para agendar.' }]);
    const profesional = await this.db.query<{ es_demo: boolean }>(`SELECT es_demo FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [pedido.profesionalId, cuentaId]);
    if (!profesional.rows[0]) throw new ErrorNoEncontrado('No encontramos el profesional.');
    // Una cita no mezcla demostración y realidad: un cliente real con una
    // profesional inventada no tendría quién la atienda, y un cliente
    // inventada en la agenda de una real le quita el hueco a alguien. La cita
    // de un cliente de demostración es de demostración para que «borrar los datos de demostración» se la lleve.
    const esDemo = cliente.rows[0].es_demo === true;
    if (profesional.rows[0].es_demo !== esDemo) {
      throw new ErrorReglaNegocio(
        esDemo
          ? 'Este cliente es de demostración: agéndala con un profesional de demostración.'
          : 'Este profesional es de demostración: un cliente real se agenda con un profesional real.',
        [{ campo: 'profesionalId', mensaje: 'No se mezclan datos de demostración con datos reales.' }],
      );
    }
    if (pedido.tipo === 'servicio') {
      const previa = await this.db.query(`SELECT id FROM citas WHERE cuenta_id = $1 AND cliente_id = $2 AND tipo = 'asesoria' AND estado = 'asistio' LIMIT 1`, [cuentaId, pedido.clienteId]);
      if ((previa.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Ningún servicio se agenda sin una asesoría a la que el cliente haya asistido.');
    }
    // Quién la crea y por qué canal: lo dice la sesión, no el cuerpo,
    // para que nadie pueda atribuirle una cita a otra persona o a la IA.
    const canal = await this.canalDeCreacion(contexto.actor.id);
    const id = await this.db.transaccion(async (clienteBd) => {
      const capacidad = await clienteBd.query<{ capacidad_dia: number }>(`SELECT capacidad_dia FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
      const tope = capacidad.rows[0]?.capacidad_dia ?? 40;
      const conteo = await clienteBd.query<{ total: string }>(
        // Las citas de demostración no gastan la capacidad real del día.
        `SELECT count(*)::text AS total FROM citas WHERE cuenta_id = $1 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN} AND (inicio AT TIME ZONE '${ZONA_HORARIA}')::date = ($2::timestamptz AT TIME ZONE '${ZONA_HORARIA}')::date AND es_demo = $3`,
        [cuentaId, pedido.inicio, esDemo],
      );
      if (Number(conteo.rows[0]?.total ?? 0) >= tope) throw new ErrorReglaNegocio('Ese día ya está en la capacidad configurada. El caso queda para una persona, no se agenda solo.');
      await clienteBd.query(`SELECT id FROM profesionales WHERE id = $1 FOR UPDATE`, [pedido.profesionalId]);
      // Cruce con otra cita del profesional (AGENDA-CALENDARIO, punto 8): lo
      // único que impide agendar a mano. Va después del candado sobre el
      // profesional: dos personas agendando la misma hora a la vez no pasan
      // las dos la comprobación del cruce.
      exigirValida(
        await this.validarContra((texto, params) => clienteBd.query(texto, params), cuentaId, {
          profesionalId: pedido.profesionalId,
          inicio: pedido.inicio,
          fin: pedido.fin,
        }),
      );
      const nuevo = randomUUID();
      await clienteBd.query(
        `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado, creada_por, canal_creacion, es_demo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'propuesta', $9, $10, $11)`,
        [nuevo, cuentaId, pedido.clienteId, pedido.profesionalId, pedido.tipo, pedido.motivo, pedido.inicio, pedido.fin, contexto.actor.id, canal, esDemo],
      );
      // E-P2E: la solicitud de confirmación al profesional nace con la cita, en la misma
      // transacción. Los avisos los manda el trabajo programado de `casos-confirmacion-profesional.ts`.
      await clienteBd.query(
        `INSERT INTO confirmaciones_profesional (id, cuenta_id, cita_id, profesional_id) VALUES ($1, $2, $3, $4)
         ON CONFLICT (cita_id) DO NOTHING`,
        [randomUUID(), cuentaId, nuevo, pedido.profesionalId],
      );
      return nuevo;
    });
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'cita_creada', recurso: 'cita', recursoId: id, solicitudId: contexto.solicitudId, despues: { estado: 'propuesta', tipo: pedido.tipo, canalCreacion: canal, confirmacionProfesional: 'pendiente' } });
    return this.unaCita(cuentaId, id);
  }

  async eliminarCita(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    // Los pagos ligados a la cita se conservan (son registros contables): con ellos la cita no se borra.
    const pagos = (
      await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pagos WHERE cuenta_id = $1 AND cita_id = $2`, [cuentaId, id])
    ).rows[0]?.n ?? 0;
    if (pagos > 0) {
      throw new ErrorConflicto(
        `No se puede borrar porque tiene ${dependenciasEnPalabras([[pagos, 'pago', 'pagos']])}, que se conservan. Si no se va a hacer, cámbiala a «Cancelada».`,
      );
    }
    const resultado = await this.db.query(`DELETE FROM citas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if ((resultado.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cita_eliminada',
      recurso: 'cita',
      recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return { eliminado: true };
  }

  async transicionar(contexto: Contexto, id: string, cuerpo: unknown): Promise<CitaVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    if (!ESTADOS_CITA.includes(origen.estado as EstadoCita)) {
      throw new ErrorValidacion('Estado no permitido.', [{ campo: 'estado', mensaje: `Usa: ${ESTADOS_CITA.join(', ')}.` }]);
    }
    const destino = origen.estado as EstadoCita;
    await exigirVisible(this.db, contexto, cuentaId, 'cita', id);
    const actual = await this.db.query<FilaCita>(`SELECT ${COLUMNAS_CITA} FROM citas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const fila = actual.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (!this.maquina.permite(fila.estado, destino)) throw new ErrorReglaNegocio(`No se puede pasar de ${fila.estado} a ${destino}.`);
    // $3 se castea a text de forma explícita: sin el cast, Postgres deduce
    // "character varying" por la asignación a estado y "text" por la
    // comparación, y aborta con "inconsistent types deduced for parameter $3",
    // lo que rompía toda transición de cita.
    await this.db.query(`UPDATE citas SET estado = $3::text, confirmada_por = CASE WHEN $3::text = 'confirmada_local' THEN $4 ELSE confirmada_por END WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, destino, contexto.actor.id]);
    // Deshacer una marca se audita con acción propia. Corregir está permitido
    // —marcar «asistió» en la fila de al lado pasa a diario—, pero quien revise
    // después tiene que poder distinguir de un vistazo una cita que siguió su
    // curso de otra a la que se le cambió el desenlace ya puesto.
    const correccion = this.maquina.esCorreccion(fila.estado, destino);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: correccion ? 'cita_correccion' : 'cita_transicion',
      recurso: 'cita',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: fila.estado },
      despues: { estado: destino },
    });
    return this.unaCita(cuentaId, id);
  }

  private async unaCita(cuentaId: string, id: string): Promise<CitaVista> {
    const consulta = await this.db.query<FilaCita>(`SELECT ${COLUMNAS_CITA} FROM citas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    return this.cita(fila);
  }

  private cita(fila: FilaCita): CitaVista {
    return {
      id: fila.id,
      clienteId: fila.cliente_id,
      profesionalId: fila.profesional_id,
      tipo: fila.tipo,
      motivo: fila.motivo,
      inicio: fila.inicio.toISOString(),
      fin: fila.fin.toISOString(),
      estado: fila.estado,
      intentosConfirmacion: fila.intentos_confirmacion,
      creadaPor: fila.creada_por,
      canalCreacion: fila.canal_creacion,
      llamadasSinRespuesta: Number(fila.llamadas_sin_respuesta ?? 0),
      ultimaLlamadaContestadaEn: fila.ultima_llamada_contestada_en
        ? new Date(fila.ultima_llamada_contestada_en).toISOString()
        : null,
    };
  }

  /**
   * Canal de creación de una cita hecha desde el panel.
   *
   * Sale de los roles de negocio de quien la crea: la cuenta de
   * servicio es la IA; asesoría y supervisión son el contact center; recepción
   * es recepción. Quien no tiene ninguno de esos roles (dirección, un admin
   * de plataforma) deja el canal en nulo: no se inventa.
   */
  private async canalDeCreacion(usuarioId: string): Promise<CanalCreacionCita | null> {
    const roles = await this.db.query<{ codigo: string }>(
      `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1`,
      [usuarioId],
    );
    const codigos = new Set(roles.rows.map(fila => fila.codigo));
    if (codigos.has('SISTEMA')) return 'agente_ia';
    if (codigos.has('ASESOR') || codigos.has('SUPERVISOR')) return 'asesor';
    if (codigos.has('RECEPCION')) return 'recepcion';
    return null;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }

  private texto(valor: unknown): string | null {
    return typeof valor === 'string' && valor.trim() ? valor.trim() : null;
  }
}

interface FilaCita {
  id: string;
  cliente_id: string;
  profesional_id: string;
  tipo: TipoCita;
  motivo: string;
  inicio: Date;
  fin: Date;
  estado: EstadoCita;
  intentos_confirmacion: number;
  creada_por: string | null;
  canal_creacion: CanalCreacionCita | null;
  llamadas_sin_respuesta: number | string | null;
  ultima_llamada_contestada_en: Date | null;
}
