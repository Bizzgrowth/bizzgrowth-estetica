import { ZONA_HORARIA, instanteEnZona } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  DIAS_MAXIMOS_BLOQUEO_PUNTUAL,
  DIAS_MAXIMOS_RESUMEN_AGENDA,
  ESTADOS_RESERVA_QUE_OCUPAN,
  TIPOS_BLOQUEO_PROFESIONAL,
  colorProfesional,
  type BloqueoCalendario,
  type CalendarioAgenda,
  type CitaCalendario,
  type ProfesionalCalendario,
  type EstadoCita,
  type FranjaCalendario,
  type Lista,
  type ReservaIaCalendario,
  type ResumenAgenda,
  type TipoBloqueoProfesional,
  type TipoCita,
} from '../../comun/contratos';
import { CalendarioZona } from '../../agenda/calendario';
import { SQL_ESTADOS_CITA_QUE_NO_OCUPAN } from '../../agenda/maquina-citas';
import { alcanceClientes, clientesPropias, type AlcanceClientes } from '../../nucleo/alcance-clientes';
import { ambitoDeRuta, filtroPropios, idsVisibles, type Ambito } from '../../nucleo/ambito-propios';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { FESTIVOS_NACIONALES } from '../protocolos/motor-protocolos';
import { exigirCuenta } from '../exigir';
import { exigirAgendaQueAdministra } from './agendas-que-administra';
import { profesionalesPropios } from './casos-agenda';
import { profesionalVigente } from './ficha-profesional';

/**
 * Calendario de la agenda (fase 1 del calendario nuevo) y bloqueos de
 * profesional.
 *
 * Una sola respuesta trae todo lo que la rejilla necesita para pintar el
 * rango: profesionales con su jornada, sus bloqueos y sus citas, los cierres
 * del negocio, los festivos y lo que apartó la IA. Así el panel no encadena
 * una petición por profesional y lo que ve es coherente entre columnas.
 *
 * Decisiones del usuario (fase 1): una sola sede; la rejilla va del primer
 * inicio al último fin de las franjas de los profesionales visibles (07:00 a
 * 18:00 si no hay ninguna); las citas canceladas y liberadas no se devuelven;
 * las reservas de la IA van como franja de solo lectura, sin profesional;
 * cada profesional ve solo lo suyo; el color se calcula y la foto es la del
 * usuario; el intervalo para agendar es de 30 minutos.
 */

/** Rango máximo de una consulta: dos semanas, como `agenda/huecos`. */
export const DIAS_MAXIMOS_CALENDARIO = 14;

/** Horario de la rejilla cuando ningún profesional visible tiene jornada configurada. */
export const HORARIO_POR_DEFECTO = { inicio: '07:00', fin: '18:00' } as const;

/** Intervalo para agendar (minutos). */
export const INTERVALO_POR_DEFECTO = 30;

/** El mismo tope que `bloqueos_profesional.motivo varchar(200)` (067). */
const MAX_MOTIVO = 200;

/** Columnas de una regla de bloqueo; una sola lista para leer, crear y borrar. */
const COLUMNAS_BLOQUEO = 'id, profesional_id, clase, inicio, fin, dia_semana, hora_inicio::text, hora_fin::text, tipo, motivo, creado_en';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ES_HORA = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** Tratamientos que no cuentan para las iniciales («Dr. Ana Pérez» → «AP»). */
const TRATAMIENTOS = new Set(['dr', 'dr.', 'dra', 'dra.', 'sr', 'sr.', 'sra', 'sra.', 'lic', 'lic.', 'ing', 'ing.', 'prof', 'prof.', 'profesional']);

/** Un bloqueo de profesional tal como se guarda: la regla, sin expandir. */
export interface BloqueoProfesionalVista {
  id: string;
  profesionalId: string;
  clase: 'puntual' | 'semanal';
  /** Puntual: instantes ISO. Semanal: `null`. */
  inicio: string | null;
  fin: string | null;
  /** Semanal: 0 domingo … 6 sábado y horas HH:MM del negocio. Puntual: `null`. */
  diaSemana: number | null;
  horaInicio: string | null;
  horaFin: string | null;
  tipo: TipoBloqueoProfesional;
  motivo: string | null;
  creadoEn: string;
}

@Injectable()
export class CasosCalendario {
  private readonly zona = new CalendarioZona(ZONA_HORARIA);

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
  ) {}

  //*********************************//
  //****  Calendario             ****//
  //*********************************//

  /**
   * El calendario de `desde` a `hasta` (AAAA-MM-DD, ambos incluidos, máximo
   * 14 días), opcionalmente de un solo profesional.
   *
   * Lleva nombres de clientes: cada lectura con citas queda en auditoría,
   * como `cliente_leido` o `conversaciones_leidas`.
   *
   * Ver la cita (`cita:leer`) no es ver al cliente (protección de datos): el nombre
   * solo va si quien pregunta tiene `cliente:leer` sobre ella, con el ámbito
   * de su rol (`alcanceClientes`: todas o solo las suyas). Si no, va `null`
   * sin descifrar nada y el panel pinta «Cliente». AUXILIAR, por ejemplo, ve
   * la agenda de todos pero solo el nombre de sus clientes.
   *
   * Con `cita:leer` «propios» (la asesora, que ve las columnas de todos para
   * agendar), una cita que no es suya (`ambito-propios.ts`) sale como hueco
   * ocupado: sin nombre ni motivo.
   */
  async calendario(contexto: Contexto, consulta: Record<string, unknown>): Promise<CalendarioAgenda> {
    const cuentaId = exigirCuenta(contexto);
    const { desde, hasta } = this.leerRango(consulta);
    const pedido = this.leerProfesionalOpcional(consulta.profesionalId);
    const { profesionales, limitado } = await this.profesionalesDelAlcance(contexto, cuentaId, pedido);

    const dias = diasDelRango(desde, hasta);
    const desdeInstante = instante(desde, '00:00');
    const hastaInstante = instante(sumarDia(hasta), '00:00');

    const ids = profesionales.map(fila => fila.id);
    const nombres = await alcanceClientes(this.db, contexto);
    const ambitoCitas = await ambitoDeRuta(this.db, contexto, ['cita:leer']);

    const [franjas, bloqueos, citas, bloqueosNegocio, reservasIa] = await Promise.all([
      this.franjas(cuentaId, ids),
      this.bloqueosExpandidos(cuentaId, ids, dias, desdeInstante, hastaInstante),
      this.citas(cuentaId, ids, desdeInstante, hastaInstante, contexto.actor.id, nombres, ambitoCitas),
      this.bloqueosDeNegocio(cuentaId, desde, hasta, dias),
      this.reservasIa(cuentaId, desdeInstante, hastaInstante),
    ]);

    const columnas: ProfesionalCalendario[] = profesionales.map(fila => ({
      id: fila.id,
      nombre: fila.nombre_visible,
      especialidades: fila.especialidades ?? [],
      foto: fila.foto,
      color: fila.color ?? colorProfesional(fila.id),
      iniciales: iniciales(fila.nombre_visible),
      intervaloMinutos: INTERVALO_POR_DEFECTO,
      franjas: franjas.get(fila.id) ?? [],
      bloqueos: bloqueos.get(fila.id) ?? [],
      citas: citas.get(fila.id) ?? [],
    }));

    const totalCitas = columnas.reduce((suma, columna) => suma + columna.citas.length, 0);
    const conNombre = columnas.reduce((suma, columna) => suma + columna.citas.filter(cita => cita.clienteNombre !== null).length, 0);
    // Solo se audita la lectura que trae nombres de clientes: un calendario
    // sin citas no expone a nadie, y el panel lo refresca cada minuto.
    if (totalCitas > 0) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'agenda_calendario_leido',
        recurso: 'agenda',
        recursoId: pedido,
        solicitudId: contexto.solicitudId,
        despues: {
          desde,
          hasta,
          profesionales: ids.length,
          citas: totalCitas,
          alcance: limitado ? 'propios' : 'todos',
          nombresClientes: nombres,
          citasConNombre: conNombre,
        },
      });
    }

    return {
      desde,
      hasta,
      horario: this.horario(columnas),
      profesionales: columnas,
      bloqueosNegocio,
      reservasIa,
      ...(limitado ? { soloPropia: true } : {}),
    };
  }

  /**
   * Resumen de ocupación para las vistas Mes y Año: cuántas citas tiene cada
   * día de `desde` a `hasta` (AAAA-MM-DD del negocio, ambos incluidos, máximo
   * `DIAS_MAXIMOS_RESUMEN_AGENDA`) y si es festivo nacional. Van todos los días
   * del rango, también los de 0, en orden.
   *
   * Cuenta con las reglas de `calendario()`, sin copiarlas: el mismo ámbito y
   * los mismos profesionales visibles (`profesionalesDelAlcance`: un
   * profesional limitado a lo suyo recibe 403 si pide otro) y las mismas
   * citas (sin las de `ESTADOS_CITA_QUE_NO_OCUPAN`, las que cruzan el día). No
   * cuenta las reservas de la agenda de la IA: no tienen profesional (la
   * vista Día las pinta aparte, `reservasIa`). Una cita cuenta
   * en cada día del negocio que toca, como la pinta la vista Día: el número de un
   * día es el de las citas que se ven al abrirlo.
   *
   * Solo fechas y números, sin nada de clientes: no se descifra nada y, como
   * el calendario sin citas, no se audita. Con `cita:leer` «propios» cuenta
   * solo sus citas (`ambito-propios.ts`).
   */
  async resumen(contexto: Contexto, consulta: Record<string, unknown>): Promise<ResumenAgenda> {
    const cuentaId = exigirCuenta(contexto);
    const { desde, hasta } = this.leerRango(consulta, DIAS_MAXIMOS_RESUMEN_AGENDA);
    const pedido = this.leerProfesionalOpcional(consulta.profesionalId);
    const { profesionales } = await this.profesionalesDelAlcance(contexto, cuentaId, pedido);
    const ids = profesionales.map(fila => fila.id);
    const ambitoCitas = await ambitoDeRuta(this.db, contexto, ['cita:leer']);
    const festivo = (fecha: string) => FESTIVOS_NACIONALES.has(fecha);
    // Sin columnas que ver (profesional sin ficha), todos los días van en 0, como el calendario vacío.
    if (ids.length === 0) {
      return { desde, hasta, dias: diasDelRango(desde, hasta).map(fecha => ({ fecha, citas: 0, festivo: festivo(fecha) })) };
    }

    // Una consulta: `generate_series` da cada día del rango (los que no tienen
    // citas quedan en 0) y cada cita se reparte en los días del negocio que toca
    // (casi siempre uno; dos si cruza la medianoche). El filtro del rango es el
    // mismo de `citas()`: empieza antes del fin y termina después del inicio.
    const consultaDias = await this.db.query<{ fecha: string; citas: number }>(
      `WITH dias AS (
         -- Fechas sin zona (timestamp, no timestamptz): el día no depende de la zona de la sesión.
         SELECT g.dia::date AS fecha
         FROM generate_series($2::date::timestamp, $3::date::timestamp, interval '1 day') AS g(dia)
       ),
       conteo AS (
         SELECT t.dia::date AS fecha, count(*)::int AS citas
         FROM citas c
         CROSS JOIN LATERAL generate_series(
           (c.inicio AT TIME ZONE '${ZONA_HORARIA}')::date::timestamp,
           -- El fin es exclusivo: una cita que acaba a medianoche no toca el día siguiente.
           ((c.fin AT TIME ZONE '${ZONA_HORARIA}') - interval '1 microsecond')::date::timestamp,
           interval '1 day'
         ) AS t(dia)
         WHERE c.cuenta_id = $1 AND c.profesional_id = ANY($4::uuid[])
           AND c.estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN}
           AND c.inicio < $6 AND c.fin > $5${filtroPropios('cita', ambitoCitas, 'c', '$1', '$7::uuid')}
         GROUP BY 1
       )
       SELECT to_char(d.fecha, 'YYYY-MM-DD') AS fecha, coalesce(k.citas, 0)::int AS citas
       FROM dias d
       LEFT JOIN conteo k ON k.fecha = d.fecha
       ORDER BY d.fecha`,
      [cuentaId, desde, hasta, ids, instante(desde, '00:00'), instante(sumarDia(hasta), '00:00'), contexto.actor.id],
    );

    return {
      desde,
      hasta,
      dias: consultaDias.rows.map(fila => ({
        fecha: fila.fecha,
        citas: Number(fila.citas),
        festivo: festivo(fila.fecha),
      })),
    };
  }

  /**
   * Los profesionales que quien pregunta puede ver, ya cruzados con el que
   * pidió y con `profesionalesVisibles`. Lo comparten `calendario()` y
   * `resumen()` para que las dos vistas cuenten sobre las mismas columnas.
   * Pedir uno que no existe en la cuenta (o retirado) es 404.
   */
  private async profesionalesDelAlcance(
    contexto: Contexto,
    cuentaId: string,
    pedido: string | null,
  ): Promise<{ profesionales: FilaProfesional[]; limitado: boolean }> {
    const { filtro, limitado } = await this.filtroDeAlcance(contexto, pedido);
    const profesionales = filtro !== null && filtro.length === 0 ? [] : await this.profesionalesVisibles(cuentaId, filtro);
    if (pedido && profesionales.length === 0) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    return { profesionales, limitado };
  }

  /**
   * Qué profesionales puede ver quien pregunta, ya cruzado con el que pidió:
   * `null` es «todos» y una lista (quizá vacía) es «solo estos».
   *
   * La regla del ámbito «propios» es una sola en el CRM:
   * `profesionalesPropios` de `casos-agenda.ts`, la misma que aplica
   * `GET /agenda/citas`. Pedir un profesional fuera de la lista es un intento
   * explícito: se niega (403) en vez de devolver vacío, para que el panel no
   * pinte «libre» una agenda que no lo está.
   */
  private async filtroDeAlcance(
    contexto: Contexto,
    pedido: string | null,
  ): Promise<{ filtro: string[] | null; limitado: boolean }> {
    const propios = await profesionalesPropios(this.db, contexto);
    if (propios === null) return { filtro: pedido ? [pedido] : null, limitado: false };
    if (pedido && !propios.includes(pedido)) throw new ErrorProhibido('Solo puedes ver tu propia agenda.');
    return { filtro: pedido ? [pedido] : propios, limitado: true };
  }

  /**
   * Los profesionales que salen en el calendario: los vigentes de la cuenta
   * (`profesionalVigente`: sin desactivar y, si tienen usuario, con el
   * usuario activo; muchos no usan el CRM y no tienen usuario). Los de demostración no salen: son
   * los mismos que lista «Horario de los profesionales», así las dos vistas dicen lo mismo. `ids`
   * null es «todos».
   */
  private async profesionalesVisibles(cuentaId: string, ids: string[] | null): Promise<FilaProfesional[]> {
    const parametros: unknown[] = [cuentaId];
    let filtro = '';
    if (ids !== null) {
      parametros.push(ids);
      filtro = ' AND e.id = ANY($2::uuid[])';
    }
    const consulta = await this.db.query<FilaProfesional>(
      `SELECT e.id, e.nombre_visible, e.especialidades, e.color, u.foto
       FROM profesionales e
       LEFT JOIN usuarios u ON u.id = e.usuario_id
       WHERE e.cuenta_id = $1 AND ${profesionalVigente('e')} AND NOT e.es_demo${filtro}
       ORDER BY e.nombre_visible, e.id`,
      parametros,
    );
    return consulta.rows;
  }

  private async franjas(cuentaId: string, ids: string[]): Promise<Map<string, FranjaCalendario[]>> {
    const salida = new Map<string, FranjaCalendario[]>();
    if (ids.length === 0) return salida;
    const consulta = await this.db.query<{ profesional_id: string; dia_semana: number; hora_inicio: string; hora_fin: string }>(
      `SELECT profesional_id, dia_semana, hora_inicio::text, hora_fin::text
       FROM disponibilidad WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[])
       ORDER BY dia_semana, hora_inicio`,
      [cuentaId, ids],
    );
    for (const fila of consulta.rows) {
      agregar(salida, fila.profesional_id, {
        diaSemana: fila.dia_semana,
        // `hora_inicio::text` llega como «09:00:00»; el contrato usa HH:MM.
        horaInicio: fila.hora_inicio.slice(0, 5),
        horaFin: fila.hora_fin.slice(0, 5),
      });
    }
    return salida;
  }

  /**
   * Bloqueos de cada profesional en el rango. Los puntuales salen tal cual
   * (si cruzan el rango); los semanales se repiten en cada día del rango que
   * cae en su día de la semana, con el id de la regla para poder borrarla.
   */
  private async bloqueosExpandidos(
    cuentaId: string,
    ids: string[],
    dias: string[],
    desde: Date,
    hasta: Date,
  ): Promise<Map<string, BloqueoCalendario[]>> {
    const salida = new Map<string, BloqueoCalendario[]>();
    if (ids.length === 0) return salida;
    const consulta = await this.db.query<FilaBloqueo>(
      `SELECT ${COLUMNAS_BLOQUEO}
       FROM bloqueos_profesional
       WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[])
         AND ((clase = 'puntual' AND inicio < $4 AND fin > $3) OR clase = 'semanal')`,
      [cuentaId, ids, desde, hasta],
    );
    for (const fila of consulta.rows) {
      if (fila.clase === 'puntual' && fila.inicio && fila.fin) {
        agregar(salida, fila.profesional_id, {
          id: fila.id,
          inicio: new Date(fila.inicio).toISOString(),
          fin: new Date(fila.fin).toISOString(),
          tipo: fila.tipo,
          motivo: fila.motivo,
          origen: 'profesional',
        });
        continue;
      }
      if (fila.dia_semana === null || !fila.hora_inicio || !fila.hora_fin) continue;
      for (const dia of dias) {
        if (diaSemana(dia) !== fila.dia_semana) continue;
        agregar(salida, fila.profesional_id, {
          id: fila.id,
          inicio: instante(dia, fila.hora_inicio.slice(0, 5)).toISOString(),
          fin: instante(dia, fila.hora_fin.slice(0, 5)).toISOString(),
          tipo: fila.tipo,
          motivo: fila.motivo,
          origen: 'profesional',
        });
      }
    }
    for (const lista of salida.values()) lista.sort((a, b) => a.inicio.localeCompare(b.inicio));
    return salida;
  }

  /**
   * Citas vivas de los profesionales visibles en el rango. Canceladas y
   * liberadas no ocupan agenda y no se devuelven (decisión del usuario).
   *
   * El nombre del cliente solo se descifra si `nombres` lo permite: con
   * `todas`, siempre; con `propias`, si es suya (`clientesPropias`); con
   * `ninguna`, nunca.
   */
  private async citas(
    cuentaId: string,
    ids: string[],
    desde: Date,
    hasta: Date,
    actorId: string,
    nombres: AlcanceClientes,
    ambitoCitas: Ambito,
  ): Promise<Map<string, CitaCalendario[]>> {
    const salida = new Map<string, CitaCalendario[]>();
    if (ids.length === 0) return salida;
    const consulta = await this.db.query<FilaCitaCalendario>(
      `SELECT c.id, c.profesional_id, c.cliente_id, c.tipo, c.motivo, c.inicio, c.fin, c.estado,
              c.llegada_en, c.atencion_cerrada_en, c.confirmada_via, c.confirmo_cliente_en, c.nota_bloqueo,
              p.nombres_cifrado, p.primer_apellido_cifrado, p.segundo_apellido_cifrado
       FROM citas c
       JOIN clientes p ON p.id = c.cliente_id
       WHERE c.cuenta_id = $1 AND c.profesional_id = ANY($2::uuid[])
         AND c.estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN}
         AND c.inicio < $4 AND c.fin > $3
       ORDER BY c.inicio, c.id`,
      [cuentaId, ids, desde, hasta],
    );
    const propias =
      nombres === 'propias'
        ? await clientesPropias(this.db, cuentaId, actorId, consulta.rows.map(fila => fila.cliente_id))
        : new Set<string>();
    const citasSuyas =
      ambitoCitas === 'todos' ? null : await idsVisibles(this.db, cuentaId, actorId, 'cita', consulta.rows.map(fila => fila.id), ambitoCitas);
    const puedeVer = (clienteId: string) => nombres === 'todas' || propias.has(clienteId);
    for (const fila of consulta.rows) {
      const suya = citasSuyas === null || citasSuyas.has(fila.id);
      const conNombre = suya && puedeVer(fila.cliente_id);
      agregar(salida, fila.profesional_id, {
        id: fila.id,
        profesionalId: fila.profesional_id,
        clienteId: fila.cliente_id,
        clienteNombre: conNombre ? this.nombreCliente(fila) : null,
        ...(conNombre ? {} : { sinNombre: suya ? ('sin_permiso' as const) : ('otra_persona' as const) }),
        tipo: fila.tipo,
        motivo: suya ? fila.motivo : null,
        inicio: new Date(fila.inicio).toISOString(),
        fin: new Date(fila.fin).toISOString(),
        estado: fila.estado,
        llegadaEn: iso(fila.llegada_en),
        atencionCerradaEn: iso(fila.atencion_cerrada_en),
        confirmadaVia: fila.confirmada_via,
        confirmoClienteEn: iso(fila.confirmo_cliente_en),
        notaBloqueo: suya ? (fila.nota_bloqueo ?? null) : null,
      });
    }
    return salida;
  }

  /**
   * Cierres de todo el negocio: los bloqueos que el negocio pone en la agenda
   * de la IA (`agenda_ia_bloqueos`, día completo o franja) y los festivos
   * nacionales de `FESTIVOS_NACIONALES`, la única lista del CRM (042). El tipo
   * de la 042 pasa tal cual (off, festivo, cierre, vacaciones, bloqueo).
   */
  private async bloqueosDeNegocio(cuentaId: string, desde: string, hasta: string, dias: string[]): Promise<BloqueoCalendario[]> {
    const consulta = await this.db.query<{ id: string; fecha: string; desde: string | null; hasta: string | null; tipo: BloqueoCalendario['tipo']; motivo: string | null }>(
      `SELECT id, to_char(fecha, 'YYYY-MM-DD') AS fecha, desde::text, hasta::text, tipo, motivo
       FROM agenda_ia_bloqueos
       WHERE cuenta_id = $1 AND fecha >= $2::date AND fecha <= $3::date`,
      [cuentaId, desde, hasta],
    );
    const salida: BloqueoCalendario[] = consulta.rows.map(fila => ({
      id: fila.id,
      inicio: instante(fila.fecha, fila.desde ? fila.desde.slice(0, 5) : '00:00').toISOString(),
      fin: (fila.hasta ? instante(fila.fecha, fila.hasta.slice(0, 5)) : instante(sumarDia(fila.fecha), '00:00')).toISOString(),
      tipo: fila.tipo,
      motivo: fila.motivo,
      origen: 'negocio',
    }));
    for (const dia of dias) {
      if (!FESTIVOS_NACIONALES.has(dia)) continue;
      salida.push({
        id: null,
        inicio: instante(dia, '00:00').toISOString(),
        fin: instante(sumarDia(dia), '00:00').toISOString(),
        tipo: 'festivo',
        motivo: 'Festivo nacional',
        origen: 'festivo',
      });
    }
    return salida.sort((a, b) => a.inicio.localeCompare(b.inicio));
  }

  /**
   * Lo que la IA apartó o confirmó en su agenda propia (042): ocupa cupo de la
   * negocio pero no tiene profesional. Va sin datos del cliente, que la
   * reserva tampoco guarda.
   */
  private async reservasIa(cuentaId: string, desde: Date, hasta: Date): Promise<ReservaIaCalendario[]> {
    const consulta = await this.db.query<{ id: string; inicio: Date; fin: Date; estado: string }>(
      `SELECT id, inicio, fin, estado
       FROM agenda_ia_reservas
       WHERE cuenta_id = $1 AND estado = ANY($2::text[]) AND inicio < $4 AND fin > $3
       ORDER BY inicio, id`,
      [cuentaId, [...ESTADOS_RESERVA_QUE_OCUPAN], desde, hasta],
    );
    return consulta.rows.map(fila => ({
      id: fila.id,
      inicio: new Date(fila.inicio).toISOString(),
      fin: new Date(fila.fin).toISOString(),
      estado: fila.estado,
    }));
  }

  /**
   * Horas de la rejilla: del primer inicio al último fin de las franjas de los
   * profesionales visibles, redondeado a la hora. Se amplía para que quepa
   * cualquier cita del rango que caiga fuera de la jornada (una cita a las
   * 18:30 no puede quedar fuera de la vista).
   */
  private horario(columnas: ProfesionalCalendario[]): CalendarioAgenda['horario'] {
    const franjas = columnas.flatMap(columna => columna.franjas);
    const limites =
      franjas.length > 0
        ? {
            inicio: Math.min(...franjas.map(franja => minutos(franja.horaInicio))),
            fin: Math.max(...franjas.map(franja => minutos(franja.horaFin))),
          }
        : { inicio: minutos(HORARIO_POR_DEFECTO.inicio), fin: minutos(HORARIO_POR_DEFECTO.fin) };
    for (const cita of columnas.flatMap(columna => columna.citas)) {
      const a = this.zona.partes(new Date(cita.inicio));
      const b = this.zona.partes(new Date(cita.fin));
      const desdeMin = a.hora * 60 + a.minuto;
      // Una cita que termina a medianoche cierra el día, no lo empieza.
      const hastaMin = b.hora * 60 + b.minuto === 0 ? 24 * 60 : b.hora * 60 + b.minuto;
      limites.inicio = Math.min(limites.inicio, desdeMin);
      limites.fin = Math.max(limites.fin, hastaMin);
    }
    const desdeHora = Math.floor(limites.inicio / 60) * 60;
    const hastaHora = Math.min(24 * 60, Math.ceil(limites.fin / 60) * 60);
    return { inicio: hhmm(desdeHora), fin: hhmm(hastaHora) };
  }

  private nombreCliente(fila: { nombres_cifrado: string | null; primer_apellido_cifrado: string | null; segundo_apellido_cifrado: string | null }): string {
    return [
      this.cifrador.abrir(fila.nombres_cifrado),
      this.cifrador.abrir(fila.primer_apellido_cifrado),
      this.cifrador.abrir(fila.segundo_apellido_cifrado),
    ]
      .filter(Boolean)
      .join(' ');
  }

  //*********************************//
  //****  Bloqueos de profesional ****//
  //*********************************//

  /**
   * Las reglas de bloqueo (sin expandir), de un profesional o de todos. Con
   * el mismo ámbito que el calendario: el motivo es texto libre, así que un
   * profesional limitado a lo suyo solo lista sus reglas.
   */
  async listarBloqueos(contexto: Contexto, profesionalId?: unknown): Promise<Lista<BloqueoProfesionalVista>> {
    const cuentaId = exigirCuenta(contexto);
    const pedido = this.leerProfesionalOpcional(profesionalId);
    const { filtro: ids } = await this.filtroDeAlcance(contexto, pedido);
    if (ids !== null && ids.length === 0) return { items: [], siguienteCursor: null };
    const parametros: unknown[] = [cuentaId];
    let filtro = '';
    if (ids !== null) {
      parametros.push(ids);
      filtro = ' AND profesional_id = ANY($2::uuid[])';
    }
    const consulta = await this.db.query<FilaBloqueo>(
      `SELECT ${COLUMNAS_BLOQUEO}
       FROM bloqueos_profesional WHERE cuenta_id = $1${filtro}
       ORDER BY profesional_id, dia_semana NULLS LAST, hora_inicio NULLS LAST, inicio NULLS LAST, id`,
      parametros,
    );
    // Son pocas reglas por profesional: van todas, sin paginar.
    return { items: consulta.rows.map(fila => vistaBloqueo(fila)), siguienteCursor: null };
  }

  /**
   * Crea un bloqueo: puntual (`inicio` y `fin`, instantes ISO) o semanal
   * (`diaSemana`, `horaInicio` y `horaFin` en hora del negocio), nunca los dos.
   * No toca las citas que ya caen en él: decidir qué hacer con ellas es de
   * recepción, y la rejilla las enseña encima del bloqueo.
   */
  async crearBloqueo(contexto: Contexto, cuerpo: unknown): Promise<BloqueoProfesionalVista> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const profesionalId = typeof origen.profesionalId === 'string' ? origen.profesionalId : '';
    if (!ES_UUID.test(profesionalId)) {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'profesionalId', mensaje: 'Elige un profesional.' }]);
    }
    const tipo = origen.tipo;
    if (typeof tipo !== 'string' || !(TIPOS_BLOQUEO_PROFESIONAL as readonly string[]).includes(tipo)) {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'tipo', mensaje: `Usa: ${TIPOS_BLOQUEO_PROFESIONAL.join(', ')}.` }]);
    }
    const motivo = typeof origen.motivo === 'string' && origen.motivo.trim() ? origen.motivo.trim() : null;
    if (origen.motivo !== undefined && origen.motivo !== null && typeof origen.motivo !== 'string') {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'motivo', mensaje: 'Debe ser texto.' }]);
    }
    if (motivo && motivo.length > MAX_MOTIVO) {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'motivo', mensaje: `Máximo ${MAX_MOTIVO} caracteres.` }]);
    }
    const regla = leerClase(origen);

    const profesional = await this.db.query<{ es_demo: boolean }>(
      `SELECT es_demo FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
      [profesionalId, cuentaId],
    );
    const fila = profesional.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    await this.exigirSuAgenda(contexto, profesionalId);

    const id = randomUUID();
    // El bloqueo de un profesional de demostración es de demostración: así
    // «borrar los datos de demostración» se lo lleva con él.
    const creado = await this.db.query<FilaBloqueo>(
      `INSERT INTO bloqueos_profesional
         (id, cuenta_id, profesional_id, clase, inicio, fin, dia_semana, hora_inicio, hora_fin, tipo, motivo, creado_por, es_demo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${COLUMNAS_BLOQUEO}`,
      [
        id,
        cuentaId,
        profesionalId,
        regla.clase,
        regla.clase === 'puntual' ? regla.inicio : null,
        regla.clase === 'puntual' ? regla.fin : null,
        regla.clase === 'semanal' ? regla.diaSemana : null,
        regla.clase === 'semanal' ? regla.horaInicio : null,
        regla.clase === 'semanal' ? regla.horaFin : null,
        tipo,
        motivo,
        contexto.actor.id,
        fila.es_demo,
      ],
    );
    const vista = vistaBloqueo(creado.rows[0] as FilaBloqueo);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'bloqueo_profesional_creado',
      recurso: 'bloqueo_profesional',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      // Sin el motivo: es texto libre y puede llevar algo personal del profesional.
      despues: resumenAuditoria(vista),
    });
    return vista;
  }

  async eliminarBloqueo(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese bloqueo.');
    const deQuien = await this.db.query<{ profesional_id: string }>(
      `SELECT profesional_id FROM bloqueos_profesional WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const dueno = deQuien.rows[0];
    if (!dueno) throw new ErrorNoEncontrado('No encontramos ese bloqueo.');
    await this.exigirSuAgenda(contexto, dueno.profesional_id);
    const borrado = await this.db.query<FilaBloqueo>(
      `DELETE FROM bloqueos_profesional WHERE id = $1 AND cuenta_id = $2
       RETURNING ${COLUMNAS_BLOQUEO}`,
      [id, cuentaId],
    );
    const fila = borrado.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese bloqueo.');
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'bloqueo_profesional_eliminado',
      recurso: 'bloqueo_profesional',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: resumenAuditoria(vistaBloqueo(fila)),
    });
    return { eliminado: true };
  }

  /**
   * Con ámbito «todos» en Agenda se bloquea a cualquier profesional; con «propios» (Profesional, Asesor
   * comercial), solo la agenda propia. Es la misma regla que cambiar el horario (`agendasQueAdministra`).
   */
  private async exigirSuAgenda(contexto: Contexto, profesionalId: string): Promise<void> {
    await exigirAgendaQueAdministra(this.db, contexto, profesionalId, 'Solo puedes bloquear tu propia agenda.');
  }

  //*********************************//
  //****  Lectura de la consulta ****//
  //*********************************//

  /** `maximo`: 14 para el calendario (`DIAS_MAXIMOS_CALENDARIO`), 366 para el resumen. */
  private leerRango(consulta: Record<string, unknown>, maximo: number = DIAS_MAXIMOS_CALENDARIO): { desde: string; hasta: string } {
    const desde = consulta.desde;
    const hasta = consulta.hasta;
    if (!esFecha(desde) || !esFecha(hasta)) {
      throw new ErrorValidacion('Revisa el rango.', [{ campo: 'desde', mensaje: 'Usa AAAA-MM-DD en desde y hasta.' }]);
    }
    if (hasta < desde) {
      throw new ErrorValidacion('Revisa el rango.', [{ campo: 'hasta', mensaje: 'El hasta no puede ser anterior al desde.' }]);
    }
    // Ambos días cuentan: del lunes al domingo siguiente son 14.
    const dias = Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000) + 1;
    if (dias > maximo) {
      throw new ErrorValidacion(`El rango máximo es de ${maximo} días.`, [
        { campo: 'hasta', mensaje: `Máximo ${maximo} días, contando el primero y el último.` },
      ]);
    }
    return { desde, hasta };
  }

  private leerProfesionalOpcional(valor: unknown): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || !ES_UUID.test(valor)) {
      throw new ErrorValidacion('Revisa el profesional.', [{ campo: 'profesionalId', mensaje: 'Identificador no válido.' }]);
    }
    return valor;
  }
}

//*********************************//
//****  Apoyo                  ****//
//*********************************//

export type ReglaBloqueo =
  | { clase: 'puntual'; inicio: Date; fin: Date }
  | { clase: 'semanal'; diaSemana: number; horaInicio: string; horaFin: string };

/** Puntual o semanal, exactamente una de las dos, con su fin después de su inicio. */
export function leerClase(origen: Record<string, unknown>): ReglaBloqueo {
  const presente = (valor: unknown) => valor !== undefined && valor !== null && valor !== '';
  const puntual = presente(origen.inicio) || presente(origen.fin);
  const semanal = presente(origen.diaSemana) || presente(origen.horaInicio) || presente(origen.horaFin);
  if (puntual === semanal) {
    throw new ErrorValidacion('Elige un bloqueo puntual o uno semanal.', [
      { campo: 'clase', mensaje: 'Puntual: inicio y fin. Semanal: diaSemana, horaInicio y horaFin. No los dos.' },
    ]);
  }
  if (puntual) {
    const inicio = leerInstante(origen.inicio, 'inicio');
    const fin = leerInstante(origen.fin, 'fin');
    if (fin.getTime() <= inicio.getTime()) {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'fin', mensaje: 'El fin tiene que ser posterior al inicio.' }]);
    }
    if (fin.getTime() - inicio.getTime() > DIAS_MAXIMOS_BLOQUEO_PUNTUAL * 86_400_000) {
      throw new ErrorValidacion('Revisa el bloqueo.', [
        { campo: 'fin', mensaje: `Un bloqueo dura como máximo ${DIAS_MAXIMOS_BLOQUEO_PUNTUAL} días. Para más tiempo, desactiva al profesional.` },
      ]);
    }
    return { clase: 'puntual', inicio, fin };
  }
  const dia = Number(origen.diaSemana);
  if (!Number.isInteger(dia) || dia < 0 || dia > 6) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'diaSemana', mensaje: '0 es domingo y 6 es sábado.' }]);
  }
  const horaInicio = typeof origen.horaInicio === 'string' ? origen.horaInicio : '';
  const horaFin = typeof origen.horaFin === 'string' ? origen.horaFin : '';
  if (!ES_HORA.test(horaInicio) || !ES_HORA.test(horaFin)) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'horaInicio', mensaje: 'Usa HH:MM en horaInicio y horaFin.' }]);
  }
  if (horaFin <= horaInicio) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'horaFin', mensaje: 'La hora de fin tiene que ser posterior a la de inicio.' }]);
  }
  return { clase: 'semanal', diaSemana: dia, horaInicio, horaFin };
}

/**
 * Un instante ISO con fecha y hora que existen: `AAAA-MM-DDTHH:MM`, segundos y milésimas opcionales, y `Z` o un
 * desfase. `new Date` no falla: corre el día al 2 de marzo; aquí ese día es un 422.
 */
function leerInstante(valor: unknown, campo: 'inicio' | 'fin'): Date {
  const partes = typeof valor === 'string' ? INSTANTE_ISO.exec(valor) : null;
  if (!partes) throw new ErrorValidacion('Revisa el bloqueo.', [{ campo, mensaje: 'Usa fecha y hora ISO en inicio y fin.' }]);
  const [anio, mes, dia, hora, minuto, segundo] = partes.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const dePared = new Date(Date.UTC(anio, mes - 1, dia));
  if (dePared.getUTCFullYear() !== anio || dePared.getUTCMonth() !== mes - 1 || dePared.getUTCDate() !== dia) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo, mensaje: 'Ese día no existe.' }]);
  }
  if (hora > 23 || minuto > 59 || segundo > 59) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo, mensaje: 'Esa hora no existe.' }]);
  }
  const instante = new Date(partes[0]);
  if (Number.isNaN(instante.getTime())) {
    throw new ErrorValidacion('Revisa el bloqueo.', [{ campo, mensaje: 'Usa fecha y hora ISO en inicio y fin.' }]);
  }
  return instante;
}

/** `AAAA-MM-DDTHH:MM[:SS[.mmm]]` con `Z` o `±HH:MM`; la fecha y la hora las comprueba `leerInstante`. */
const INSTANTE_ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** La clase se lee de su columna (067), no se deduce de qué campos vienen llenos. */
function vistaBloqueo(fila: FilaBloqueo): BloqueoProfesionalVista {
  const puntual = fila.clase === 'puntual';
  return {
    id: fila.id,
    profesionalId: fila.profesional_id,
    clase: fila.clase,
    inicio: puntual && fila.inicio ? new Date(fila.inicio).toISOString() : null,
    fin: puntual && fila.fin ? new Date(fila.fin).toISOString() : null,
    diaSemana: puntual ? null : fila.dia_semana,
    horaInicio: puntual || !fila.hora_inicio ? null : fila.hora_inicio.slice(0, 5),
    horaFin: puntual || !fila.hora_fin ? null : fila.hora_fin.slice(0, 5),
    tipo: fila.tipo,
    motivo: fila.motivo,
    creadoEn: new Date(fila.creado_en).toISOString(),
  };
}

function resumenAuditoria(vista: BloqueoProfesionalVista): Record<string, unknown> {
  return {
    profesionalId: vista.profesionalId,
    clase: vista.clase,
    tipo: vista.tipo,
    inicio: vista.inicio,
    fin: vista.fin,
    diaSemana: vista.diaSemana,
    horaInicio: vista.horaInicio,
    horaFin: vista.horaFin,
  };
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
  return cuerpo as Record<string, unknown>;
}

function agregar<T>(mapa: Map<string, T[]>, clave: string, valor: T): void {
  const lista = mapa.get(clave);
  if (lista) lista.push(valor);
  else mapa.set(clave, [valor]);
}

/** AAAA-MM-DD que exista de verdad. */
function esFecha(valor: unknown): valor is string {
  return (
    typeof valor === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(valor) &&
    !Number.isNaN(Date.parse(`${valor}T12:00:00Z`)) &&
    new Date(`${valor}T12:00:00Z`).toISOString().slice(0, 10) === valor
  );
}

/** Instante de una fecha y una hora de pared de la zona del negocio. */
function instante(fecha: string, hora: string): Date {
  return instanteEnZona(fecha, hora);
}

function sumarDia(fecha: string): string {
  const momento = new Date(`${fecha}T12:00:00Z`);
  momento.setUTCDate(momento.getUTCDate() + 1);
  return momento.toISOString().slice(0, 10);
}

/** Los días del rango, ambos incluidos. */
function diasDelRango(desde: string, hasta: string): string[] {
  const dias: string[] = [];
  for (let dia = desde; dia <= hasta; dia = sumarDia(dia)) dias.push(dia);
  return dias;
}

/** 0 domingo … 6 sábado, como `disponibilidad.dia_semana`. */
function diaSemana(fecha: string): number {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay();
}

function minutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function hhmm(total: number): string {
  // 24:00 se escribe así a propósito: es el fin de la rejilla, no una hora del día siguiente.
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function iso(valor: Date | string | null): string | null {
  return valor ? new Date(valor).toISOString() : null;
}

/** Dos letras para el avatar sin foto: primera del nombre y del último apellido, sin el tratamiento («Dra.», «Lic.», «Prof.»). */
export function iniciales(nombre: string): string {
  // Solo cuentan las palabras que empiezan con letra: «(demo)», «[EJEMPLO]» o «-» no dan iniciales.
  const partes = nombre
    .trim()
    .split(/\s+/u)
    .filter(parte => /^\p{L}/u.test(parte) && !TRATAMIENTOS.has(parte.toLowerCase()));
  const primera = partes[0]?.charAt(0) ?? '';
  const ultima = partes.length > 1 ? (partes[partes.length - 1]?.charAt(0) ?? '') : '';
  return (primera + ultima).toUpperCase();
}

interface FilaProfesional {
  id: string;
  nombre_visible: string;
  especialidades: string[] | null;
  /** el color que eligió el negocio; sin él, el calculado. */
  color: string | null;
  foto: string | null;
}

interface FilaBloqueo {
  id: string;
  profesional_id: string;
  clase: 'puntual' | 'semanal';
  inicio: Date | null;
  fin: Date | null;
  dia_semana: number | null;
  hora_inicio: string | null;
  hora_fin: string | null;
  tipo: TipoBloqueoProfesional;
  motivo: string | null;
  creado_en: Date;
}

interface FilaCitaCalendario {
  id: string;
  profesional_id: string;
  cliente_id: string;
  tipo: TipoCita;
  motivo: string;
  inicio: Date;
  fin: Date;
  estado: EstadoCita;
  llegada_en: Date | null;
  atencion_cerrada_en: Date | null;
  confirmada_via: CitaCalendario['confirmadaVia'];
  confirmo_cliente_en: Date | null;
  nota_bloqueo?: string | null;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
}
