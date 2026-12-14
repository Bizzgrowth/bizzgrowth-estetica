import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  DIAS_MAXIMOS_TAREA,
  TITULO_VOLVER_A_LLAMAR,
  UMBRAL_REINCIDENCIA_NO_ASISTIO,
  hoyColombia,
  problemaFechaTarea,
  sumarDias,
  validarCambioTareaContacto,
  validarTareaContacto,
  type EstadoTareaContacto,
  type OrigenTareaContacto,
  type ParaHoyVista,
  type ResponsableTareaVista,
  type SeguimientoContactoVista,
  type TareaContactoVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoEfectivo } from '../../nucleo/guardia';
import { exigirVisible, sqlPropio } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
// A quien se le puede dejar una tarea: la misma regla que para asignar un lead.
import { SQL_PERSONA_DE_LA_NEGOCIO } from './asesora-del-lead';

type Consultable = Pick<BaseDatos, 'query'>;

/** De quién es una tarea o una llamada: la ruta lo dice, no el cuerpo. */
export type SujetoGestion = 'lead' | 'cliente';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Cerradas que se enseñan en la ficha, además de todas las pendientes. */
const CERRADAS_EN_FICHA = 10;
/** Tope de la lista «Para hoy»: es una lista de trabajo, no un reporte. */
const TOPE_PARA_HOY = 300;

/**
 * La persona de una gestión (llamada o tarea), con su otra mitad si la tiene: el cliente de un lead convertido o el
 * lead del que vino un cliente. 404 si no es de la cuenta.
 */
export async function personaDeGestion(
  db: Consultable,
  cuentaId: string,
  sujeto: SujetoGestion,
  id: string,
): Promise<{ leadId: string | null; clienteId: string | null }> {
  if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
  if (sujeto === 'lead') {
    const lead = await db.query<{ cliente_id: string | null }>(`SELECT cliente_id FROM leads WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const fila = lead.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese lead.');
    return { leadId: id, clienteId: fila.cliente_id };
  }
  const cliente = await db.query(`SELECT id FROM clientes WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
  if ((cliente.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese cliente.');
  return { leadId: null, clienteId: id };
}

/** Citas a las que no asistió un cliente (0 sin cliente). */
export async function citasSinAsistir(db: Consultable, cuentaId: string, clienteId: string | null): Promise<number> {
  if (!clienteId) return 0;
  const r = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM citas WHERE cuenta_id = $1 AND cliente_id = $2 AND estado = 'no_asistio'`,
    [cuentaId, clienteId],
  );
  return r.rows[0]?.n ?? 0;
}

/** Quién escribe: un usuario del CRM de la cuenta (desde el panel o vinculado a su usuario de Chatwoot). */
export interface Autor {
  cuentaId: string;
  actorId: string;
  solicitudId: string;
  /** Lo que se suma a la auditoría (p. ej. el id de Chatwoot de quien lo hizo). */
  detalle?: Record<string, unknown>;
}

interface FilaTarea {
  id: string;
  lead_id: string | null;
  cliente_id: string | null;
  titulo: string;
  fecha: string;
  hora: string | null;
  responsable_id: string | null;
  responsable_nombre: string | null;
  origen: OrigenTareaContacto;
  cita_id: string | null;
  estado: EstadoTareaContacto;
  creada_por_nombre: string | null;
  creado_en: Date;
  cerrada_en: Date | null;
  cerrada_por_nombre: string | null;
  lead_nombre_cifrado: string | null;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  no_asistio: number;
}

const SELECT_TAREA = `
  SELECT t.id, t.lead_id, t.cliente_id, t.titulo, to_char(t.fecha, 'YYYY-MM-DD') AS fecha, to_char(t.hora, 'HH24:MI') AS hora,
         t.responsable_id, r.nombre_completo AS responsable_nombre, t.origen, t.cita_id, t.estado,
         coalesce(c.nombre_completo, CASE WHEN t.regla_nombre IS NOT NULL THEN 'Regla «' || t.regla_nombre || '»' END) AS creada_por_nombre, t.creado_en, t.cerrada_en, x.nombre_completo AS cerrada_por_nombre,
         l.nombre_cifrado AS lead_nombre_cifrado, p.nombres_cifrado, p.primer_apellido_cifrado,
         CASE WHEN t.cliente_id IS NULL THEN 0 ELSE
           (SELECT count(*)::int FROM citas ci WHERE ci.cuenta_id = t.cuenta_id AND ci.cliente_id = t.cliente_id AND ci.estado = 'no_asistio')
         END AS no_asistio
  FROM tareas_contacto t
  LEFT JOIN usuarios r ON r.id = t.responsable_id
  LEFT JOIN usuarios c ON c.id = t.creada_por
  LEFT JOIN usuarios x ON x.id = t.cerrada_por
  LEFT JOIN leads l ON l.id = t.lead_id
  LEFT JOIN clientes p ON p.id = t.cliente_id`;

/**
 * Tareas con fecha por contacto: «llamar el jueves», con responsable, sobre un lead o un cliente. Se ven en la ficha
 * de la persona (CRM y Chatwoot) y en la lista «Para hoy» (vencidas y de hoy).
 *
 * Permisos: las de un lead son del módulo Leads (`lead:leer`) y las de un cliente, del módulo Clientes
 * (`cliente:leer`); «Para hoy» enseña solo las de los módulos que tiene quien mira. Con ámbito «propios»
 * (`ambito-propios.ts`), solo las de sus leads y clientes (la persona ajena: 404, también al cambiar una tarea), y
 * de esas cambia las suyas y las sin responsable; «Para hoy» enseña las suyas y las sin responsable. Con «todos»,
 * también las del resto del equipo.
 *
 * La tarea de llamar a quien no asistió la crea la base al marcar la cita (migración 171).
 */
@Injectable()
export class CasosTareasContacto {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'descifrar'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  /** Las tareas de la ficha de una persona (con las de su otra mitad) y si no asiste seguido. */
  async deLaPersona(contexto: Contexto, sujeto: SujetoGestion, id: string): Promise<SeguimientoContactoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, sujeto, id);
    return this.seguimientoDe(cuentaId, sujeto, id);
  }

  async seguimientoDe(cuentaId: string, sujeto: SujetoGestion, id: string, ahora: Date = new Date()): Promise<SeguimientoContactoVista> {
    const persona = await personaDeGestion(this.db, cuentaId, sujeto, id);
    const [filas, noAsistio] = await Promise.all([
      this.db.query<FilaTarea>(
        `${SELECT_TAREA}
         WHERE t.cuenta_id = $1
           AND (t.cliente_id = $2::uuid OR t.lead_id = $3::uuid
                OR t.lead_id IN (SELECT l2.id FROM leads l2 WHERE l2.cuenta_id = $1 AND l2.cliente_id = $2::uuid))
         ORDER BY (t.estado = 'pendiente') DESC,
                  CASE WHEN t.estado = 'pendiente' THEN t.fecha END ASC,
                  CASE WHEN t.estado = 'pendiente' THEN t.hora END ASC NULLS LAST,
                  t.cerrada_en DESC NULLS LAST, t.creado_en DESC
         LIMIT 200`,
        [cuentaId, persona.clienteId, persona.leadId],
      ),
      citasSinAsistir(this.db, cuentaId, persona.clienteId),
    ]);
    const hoy = hoyColombia(ahora);
    let cerradas = 0;
    const tareas = filas.rows
      .filter((f) => f.estado === 'pendiente' || ++cerradas <= CERRADAS_EN_FICHA)
      .map((f) => this.vista(f, hoy));
    return { tareas, noAsistio, reincide: noAsistio >= UMBRAL_REINCIDENCIA_NO_ASISTIO };
  }

  /** Las personas del equipo a quienes se puede dejar una tarea. */
  async responsables(contexto: Contexto): Promise<ResponsableTareaVista[]> {
    const cuentaId = exigirCuenta(contexto);
    const filas = await this.db.query<{ id: string; nombre_completo: string }>(
      `SELECT u.id, u.nombre_completo FROM usuarios u WHERE ${SQL_PERSONA_DE_LA_NEGOCIO} ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    );
    return filas.rows.map((f) => ({ id: f.id, nombre: f.nombre_completo }));
  }

  /** Crear una tarea desde el panel del CRM. */
  async crear(contexto: Contexto, sujeto: SujetoGestion, id: string, cuerpo: unknown): Promise<TareaContactoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, sujeto, id);
    return this.crearDe({ cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId }, sujeto, id, cuerpo);
  }

  /** Crear una tarea (panel o ficha de Chatwoot). Sin responsable dicho, queda de quien la crea. */
  async crearDe(autor: Autor, sujeto: SujetoGestion, id: string, cuerpo: unknown, ahora: Date = new Date()): Promise<TareaContactoVista> {
    const validado = validarTareaContacto(cuerpo, hoyColombia(ahora));
    if (!validado.valor) throw new ErrorValidacion('Revisa la tarea.', validado.detalles);
    const entrada = validado.valor;
    await personaDeGestion(this.db, autor.cuentaId, sujeto, id);
    const responsableId = entrada.responsableId === undefined ? await this.siEsDelEquipo(autor.cuentaId, autor.actorId) : entrada.responsableId;
    if (entrada.responsableId) await this.exigirDelEquipo(autor.cuentaId, entrada.responsableId);
    const tareaId = await this.insertar(this.db, autor, sujeto, id, {
      titulo: entrada.titulo,
      fecha: entrada.fecha,
      hora: entrada.hora,
      responsableId,
      origen: 'manual',
    });
    return this.unaVista(autor.cuentaId, tareaId, ahora);
  }

  /**
   * La tarea que deja una llamada con resultado «volver a llamar» (dentro de la transacción que la registra). Queda de
   * quien registró la llamada. Revisa que el día no sea pasado.
   */
  async crearPorLlamada(clienteBd: Consultable, autor: Autor, sujeto: SujetoGestion, id: string, fecha: string, ahora: Date = new Date()): Promise<string> {
    const problema = problemaFechaTarea(fecha, hoyColombia(ahora));
    if (problema) throw new ErrorValidacion('Revisa la gestión.', [{ campo: 'volverEl', mensaje: problema }]);
    const responsableId = await this.siEsDelEquipo(autor.cuentaId, autor.actorId, clienteBd);
    // Sin auditoría propia: la de la llamada lleva el id de la tarea (y no queda constancia si la transacción se deshace).
    return this.insertar(clienteBd, autor, sujeto, id, { titulo: TITULO_VOLVER_A_LLAMAR, fecha, hora: null, responsableId, origen: 'llamada' }, false);
  }

  /**
   * La tarea que crea una regla automática del pipeline («Crear una tarea»): `dias` desde hoy (hora de Colombia), con el
   * responsable que diga la regla si sigue activo en el equipo (si no, cualquiera del equipo). Una sola por ejecución y
   * paso (`tareas_contacto_una_por_paso`): un reintento no la duplica. El título no va a la auditoría.
   * Devuelve el id de la tarea y si la creó ahora (`false`: ya existía de un intento anterior).
   */
  async crearPorRegla(
    cuentaId: string,
    sujeto: SujetoGestion,
    id: string,
    datos: { titulo: string; dias: number; responsableId: string | null; reglaNombre: string; ejecucionId: string; paso: number },
    ahora: Date = new Date(),
  ): Promise<{ tareaId: string; nueva: boolean; responsableId: string | null; fecha: string }> {
    await personaDeGestion(this.db, cuentaId, sujeto, id);
    const fecha = sumarDias(hoyColombia(ahora), Math.max(0, Math.min(datos.dias, DIAS_MAXIMOS_TAREA)));
    const responsableId = datos.responsableId ? await this.siEsDelEquipo(cuentaId, datos.responsableId) : null;
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO tareas_contacto (cuenta_id, lead_id, cliente_id, titulo, fecha, responsable_id, origen, regla_ejecucion_id, regla_paso, regla_nombre)
       VALUES ($1, $2, $3, $4, $5::date, $6, 'regla', $7, $8, $9)
       ON CONFLICT (regla_ejecucion_id, regla_paso) WHERE regla_ejecucion_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [cuentaId, sujeto === 'lead' ? id : null, sujeto === 'cliente' ? id : null, datos.titulo, fecha, responsableId, datos.ejecucionId, datos.paso, datos.reglaNombre.slice(0, 80)],
    );
    const nueva = r.rows[0]?.id;
    if (!nueva) {
      const ya = await this.db.query<{ id: string }>(`SELECT id FROM tareas_contacto WHERE regla_ejecucion_id = $1 AND regla_paso = $2`, [datos.ejecucionId, datos.paso]);
      return { tareaId: ya.rows[0]!.id, nueva: false, responsableId, fecha };
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'tarea_contacto_creada',
      recurso: sujeto,
      recursoId: id,
      solicitudId: randomUUID(),
      despues: { tareaId: nueva, fecha, hora: null, responsableId, origen: 'regla', regla: datos.reglaNombre },
    });
    return { tareaId: nueva, nueva: true, responsableId, fecha };
  }

  /**
   * Cerrar, reabrir, mover de día u hora o cambiar de responsable, desde el panel. La tarea tiene que ser de esa
   * persona: la de un lead se cambia con el módulo Leads y la de un cliente, con el módulo Clientes.
   */
  async cambiar(contexto: Contexto, sujeto: SujetoGestion, personaId: string, tareaId: string, cuerpo: unknown): Promise<TareaContactoVista> {
    const cuentaId = exigirCuenta(contexto);
    const ambito = await exigirVisible(this.db, contexto, cuentaId, sujeto, personaId);
    if (ambito === 'propios' && ES_UUID.test(tareaId)) {
      const tarea = (await this.db.query<{ responsable_id: string | null }>(`SELECT responsable_id FROM tareas_contacto WHERE id = $1 AND cuenta_id = $2`, [tareaId, cuentaId])).rows[0];
      if (tarea?.responsable_id && tarea.responsable_id !== contexto.actor.id) throw new ErrorProhibido('Esta tarea es de otra persona del equipo.');
    }
    const persona = sujeto === 'lead' ? { leadId: personaId, clienteId: null } : { leadId: null, clienteId: personaId };
    return this.cambiarDe({ cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId }, tareaId, cuerpo, persona);
  }

  /**
   * El cambio, una vez comprobado que quien lo pide ve a la persona. Con `persona` (ficha de Chatwoot), la tarea tiene
   * que ser de esa persona.
   */
  async cambiarDe(
    autor: Autor,
    tareaId: string,
    cuerpo: unknown,
    persona?: { leadId: string | null; clienteId: string | null },
    ahora: Date = new Date(),
  ): Promise<TareaContactoVista> {
    const fila = await this.filaPropia(autor.cuentaId, tareaId);
    if (persona) {
      const suya = (fila.cliente_id !== null && fila.cliente_id === persona.clienteId) || (fila.lead_id !== null && fila.lead_id === persona.leadId);
      if (!suya) throw new ErrorNoEncontrado('No encontramos esa tarea.');
    }
    const validado = validarCambioTareaContacto(cuerpo, hoyColombia(ahora));
    if (!validado.valor) throw new ErrorValidacion('Revisa la tarea.', validado.detalles);
    const cambio = validado.valor;
    if (cambio.responsableId) await this.exigirDelEquipo(autor.cuentaId, cambio.responsableId);

    const sets: string[] = [];
    const valores: unknown[] = [tareaId, autor.cuentaId];
    const poner = (columna: string, valor: unknown) => {
      valores.push(valor);
      sets.push(`${columna} = $${valores.length}`);
    };
    if (cambio.estado !== undefined && cambio.estado !== fila.estado) {
      poner('estado', cambio.estado);
      if (cambio.estado === 'pendiente') {
        sets.push('cerrada_en = NULL', 'cerrada_por = NULL');
      } else {
        sets.push('cerrada_en = now()');
        poner('cerrada_por', autor.actorId);
      }
    }
    if (cambio.fecha !== undefined) poner('fecha', cambio.fecha);
    if (cambio.hora !== undefined) poner('hora', cambio.hora);
    if (cambio.responsableId !== undefined) poner('responsable_id', cambio.responsableId);
    if (sets.length > 0) {
      await this.db.query(`UPDATE tareas_contacto SET ${sets.join(', ')} WHERE id = $1 AND cuenta_id = $2`, valores);
      await this.auditor.registrar({
        cuentaId: autor.cuentaId,
        actorId: autor.actorId,
        accion: 'tarea_contacto_cambiada',
        recurso: 'tarea_contacto',
        recursoId: tareaId,
        solicitudId: autor.solicitudId,
        antes: { estado: fila.estado, fecha: fila.fecha, hora: fila.hora, responsableId: fila.responsable_id },
        despues: { ...cambio, ...(autor.detalle ?? {}) },
      });
    }
    return this.unaVista(autor.cuentaId, tareaId, ahora);
  }

  /**
   * «Para hoy»: las pendientes vencidas y las de hoy, de los módulos que tiene quien mira. `alcance=todas` solo con
   * ámbito «todos» en alguno de esos módulos; si no, las suyas y las sin responsable.
   */
  async paraHoy(contexto: Contexto, alcanceCrudo: unknown, ahora: Date = new Date()): Promise<ParaHoyVista> {
    const cuentaId = exigirCuenta(contexto);
    const [ambitoLeads, ambitoClientes] = await Promise.all([
      ambitoEfectivo(this.db, contexto, 'lead:leer'),
      ambitoEfectivo(this.db, contexto, 'cliente:leer'),
    ]);
    if (!ambitoLeads && !ambitoClientes) throw new ErrorProhibido('No tienes acceso a Leads ni a Clientes.');
    const puedeVerTodas = ambitoLeads === 'todos' || ambitoClientes === 'todos';
    const alcance: 'mias' | 'todas' = alcanceCrudo === 'todas' && puedeVerTodas ? 'todas' : 'mias';
    const hoy = hoyColombia(ahora);
    const filas = await this.db.query<FilaTarea>(
      `${SELECT_TAREA}
       WHERE t.cuenta_id = $1 AND t.estado = 'pendiente' AND t.fecha <= $2::date
         AND (($3::boolean AND t.lead_id IS NOT NULL
               AND ($7::boolean OR EXISTS (SELECT 1 FROM leads tl WHERE tl.id = t.lead_id AND ${sqlPropio('lead', 'tl', '$1', '$6::uuid')})))
           OR ($4::boolean AND t.cliente_id IS NOT NULL
               AND ($8::boolean OR EXISTS (SELECT 1 FROM clientes tp WHERE tp.id = t.cliente_id AND ${sqlPropio('cliente', 'tp', '$1', '$6::uuid')}))))
         AND ($5::boolean OR t.responsable_id = $6::uuid OR t.responsable_id IS NULL)
       ORDER BY t.fecha ASC, t.hora ASC NULLS LAST, t.creado_en ASC
       LIMIT ${TOPE_PARA_HOY}`,
      [cuentaId, hoy, ambitoLeads !== null, ambitoClientes !== null, alcance === 'todas', contexto.actor.id, ambitoLeads === 'todos', ambitoClientes === 'todos'],
    );
    const tareas = filas.rows.map((f) => this.vista(f, hoy));
    return {
      hoy,
      vencidas: tareas.filter((t) => t.vencida),
      deHoy: tareas.filter((t) => !t.vencida),
      alcance,
      puedeVerTodas,
    };
  }

  private async insertar(
    clienteBd: Consultable,
    autor: Autor,
    sujeto: SujetoGestion,
    id: string,
    datos: { titulo: string; fecha: string; hora: string | null; responsableId: string | null; origen: OrigenTareaContacto },
    auditar = true,
  ): Promise<string> {
    const r = await clienteBd.query<{ id: string }>(
      `INSERT INTO tareas_contacto (cuenta_id, lead_id, cliente_id, titulo, fecha, hora, responsable_id, origen, creada_por)
       VALUES ($1, $2, $3, $4, $5::date, $6::time, $7, $8, $9)
       RETURNING id`,
      [
        autor.cuentaId,
        sujeto === 'lead' ? id : null,
        sujeto === 'cliente' ? id : null,
        datos.titulo,
        datos.fecha,
        datos.hora,
        datos.responsableId,
        datos.origen,
        autor.actorId,
      ],
    );
    const tareaId = r.rows[0]!.id;
    if (!auditar) return tareaId;
    // El título no va a la auditoría: puede llevar datos de la persona.
    await this.auditor.registrar({
      cuentaId: autor.cuentaId,
      actorId: autor.actorId,
      accion: 'tarea_contacto_creada',
      recurso: sujeto,
      recursoId: id,
      solicitudId: autor.solicitudId,
      despues: { tareaId, fecha: datos.fecha, hora: datos.hora, responsableId: datos.responsableId, origen: datos.origen, ...(autor.detalle ?? {}) },
    });
    return tareaId;
  }

  private async filaPropia(cuentaId: string, tareaId: string): Promise<FilaTarea> {
    if (!ES_UUID.test(tareaId)) throw new ErrorNoEncontrado('No encontramos esa tarea.');
    const r = await this.db.query<FilaTarea>(`${SELECT_TAREA} WHERE t.id = $1 AND t.cuenta_id = $2`, [tareaId, cuentaId]);
    const fila = r.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa tarea.');
    return fila;
  }

  private async unaVista(cuentaId: string, tareaId: string, ahora: Date): Promise<TareaContactoVista> {
    return this.vista(await this.filaPropia(cuentaId, tareaId), hoyColombia(ahora));
  }

  /** El usuario, si es una persona activa del negocio; si no (p. ej. un administrador de la plataforma), `null`. */
  private async siEsDelEquipo(cuentaId: string, usuarioId: string, clienteBd: Consultable = this.db): Promise<string | null> {
    const r = await clienteBd.query(`SELECT 1 FROM usuarios u WHERE u.id = $2 AND ${SQL_PERSONA_DE_LA_NEGOCIO}`, [cuentaId, usuarioId]);
    return (r.rowCount ?? 0) > 0 ? usuarioId : null;
  }

  private async exigirDelEquipo(cuentaId: string, usuarioId: string): Promise<void> {
    if (!(await this.siEsDelEquipo(cuentaId, usuarioId))) {
      throw new ErrorValidacion('Revisa la tarea.', [{ campo: 'responsableId', mensaje: 'Esa persona no está activa en el equipo.' }]);
    }
  }

  private vista(f: FilaTarea, hoy: string): TareaContactoVista {
    const esLead = f.lead_id !== null;
    let nombre = '';
    try {
      nombre = esLead
        ? this.cifrador.descifrar(f.lead_nombre_cifrado ?? '')
        : [f.nombres_cifrado, f.primer_apellido_cifrado].filter((x): x is string => !!x).map((x) => this.cifrador.descifrar(x)).join(' ');
    } catch {
      nombre = '';
    }
    return {
      id: f.id,
      persona: { tipo: esLead ? 'lead' : 'cliente', id: (esLead ? f.lead_id : f.cliente_id)!, nombre: nombre.trim() || 'Sin nombre' },
      titulo: f.titulo,
      fecha: f.fecha,
      hora: f.hora,
      responsable: f.responsable_id ? { id: f.responsable_id, nombre: f.responsable_nombre ?? 'Persona retirada' } : null,
      origen: f.origen,
      citaId: f.cita_id,
      estado: f.estado,
      vencida: f.estado === 'pendiente' && f.fecha < hoy,
      creadaPorNombre: f.creada_por_nombre,
      creadoEn: new Date(f.creado_en).toISOString(),
      cerradaEn: f.cerrada_en ? new Date(f.cerrada_en).toISOString() : null,
      cerradaPorNombre: f.cerrada_por_nombre,
      noAsistio: Number(f.no_asistio) || 0,
    };
  }
}
