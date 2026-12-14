import { Injectable } from '@nestjs/common';
import {
  ACCIONES_CITA_EN_BLOQUEO,
  NOTA_CITA_DEJADA_EN_BLOQUEO,
  type AccionCitaEnBloqueo,
  type CitaAfectadaBloqueo,
  type CitasAfectadasBloqueo,
  type EstadoCita,
  type ResultadoAvisoCambio,
  type ResultadoCitaEnBloqueo,
  type TipoCita,
} from '../../comun/contratos';
import { SQL_ESTADOS_CITA_QUE_NO_OCUPAN } from '../../agenda/maquina-citas';
import { alcanceClientes, clientesPropias } from '../../nucleo/alcance-clientes';
import { exigirVisible } from '../../nucleo/ambito-propios';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { exigirAgendaQueAdministra } from './agendas-que-administra';
import { CasosAgenda } from './casos-agenda';
import { leerClase } from './casos-calendario';
import { CasosConfirmaciones } from './casos-confirmaciones';
import { profesionalVigente } from './ficha-profesional';
import { candidatosEnOrden, cruzaBloqueo, estaLibre, servicioDelMotivo, type BloqueoGuardado } from './reglas-reasignacion';

/** Un bloqueo semanal (el almuerzo de los lunes) se revisa en las citas de los próximos 90 días. */
export const DIAS_REVISION_BLOQUEO_SEMANAL = 90;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MENSAJE_SU_AGENDA = 'Solo puedes bloquear tu propia agenda.';

interface FilaCitaAfectada {
  id: string;
  profesional_id: string;
  cliente_id: string;
  tipo: TipoCita;
  motivo: string | null;
  inicio: Date;
  fin: Date;
  estado: EstadoCita;
  es_demo: boolean;
  nota_bloqueo: string | null;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
}

/**
 * Reasignación asistida al bloquear la agenda de un profesional (vacaciones, congreso…).
 *
 * Antes de guardar el bloqueo, `citasAfectadas` dice qué citas vivas caen en ese tiempo y, para cada una, a quién se le
 * puede pasar a esa misma hora: los profesionales que hacen ese servicio («Quién lo atiende», en ese orden) y están
 * libres. Después, `decidir` hace con cada cita una de tres cosas: pasarla a otro profesional, moverla a otra hora (las
 * dos con las reglas de reprogramar: `CasosAgenda.reprogramarCita`) o dejarla marcada para que recepción la revise. Si se
 * pide, se le escribe al cliente la nueva fecha y hora con la plantilla aprobada de la confirmación. Todo queda en la
 * auditoría.
 */
@Injectable()
export class CasosReasignacion {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
    private readonly agenda: CasosAgenda,
    private readonly confirmaciones: CasosConfirmaciones,
  ) {}

  /** Las citas que caen en el bloqueo que se va a crear (mismo cuerpo de `POST agenda/bloqueos`). No guarda nada. */
  async citasAfectadas(contexto: Contexto, cuerpo: unknown): Promise<CitasAfectadasBloqueo> {
    const cuentaId = exigirCuenta(contexto);
    const origen = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const profesionalId = typeof origen.profesionalId === 'string' ? origen.profesionalId : '';
    if (!ES_UUID.test(profesionalId)) {
      throw new ErrorValidacion('Revisa el bloqueo.', [{ campo: 'profesionalId', mensaje: 'Elige un profesional.' }]);
    }
    const regla = leerClase(origen);
    const existe = await this.db.query(`SELECT 1 FROM profesionales WHERE id = $1 AND cuenta_id = $2`, [profesionalId, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese profesional.');
    await exigirAgendaQueAdministra(this.db, contexto, profesionalId, MENSAJE_SU_AGENDA);

    const ahora = new Date();
    const bloqueo: BloqueoGuardado =
      regla.clase === 'puntual'
        ? { clase: 'puntual', inicio: regla.inicio, fin: regla.fin, diaSemana: null, horaInicio: null, horaFin: null }
        : { clase: 'semanal', inicio: null, fin: null, diaSemana: regla.diaSemana, horaInicio: regla.horaInicio, horaFin: regla.horaFin };
    const desde = regla.clase === 'puntual' ? new Date(Math.max(regla.inicio.getTime(), ahora.getTime())) : ahora;
    const hasta = regla.clase === 'puntual' ? regla.fin : new Date(ahora.getTime() + DIAS_REVISION_BLOQUEO_SEMANAL * 86_400_000);
    if (hasta.getTime() <= desde.getTime()) return { total: 0, citas: [] };

    const filas = (
      await this.db.query<FilaCitaAfectada>(
        `SELECT c.id, c.profesional_id, c.cliente_id, c.tipo, c.motivo, c.inicio, c.fin, c.estado, c.es_demo, c.nota_bloqueo,
                p.nombres_cifrado, p.primer_apellido_cifrado, p.segundo_apellido_cifrado
           FROM citas c JOIN clientes p ON p.id = c.cliente_id
          WHERE c.cuenta_id = $1 AND c.profesional_id = $2 AND c.estado IN ('propuesta', 'confirmada_local')
            AND c.inicio < $4 AND c.fin > $3
          ORDER BY c.inicio, c.id`,
        [cuentaId, profesionalId, desde, hasta],
      )
    ).rows.filter(f => cruzaBloqueo(new Date(f.inicio), new Date(f.fin), bloqueo));
    if (filas.length === 0) return { total: 0, citas: [] };

    const nombres = await alcanceClientes(this.db, contexto);
    const propias = nombres === 'propias' ? await clientesPropias(this.db, cuentaId, contexto.actor.id, filas.map(f => f.cliente_id)) : new Set<string>();
    const puedeVer = (clienteId: string) => nombres === 'todas' || propias.has(clienteId);

    const vecinos = await this.contextoDeAlternativas(cuentaId, profesionalId, filas);
    const citas: CitaAfectadaBloqueo[] = filas.map(f => {
      const inicio = new Date(f.inicio);
      const fin = new Date(f.fin);
      const proc = servicioDelMotivo(f.motivo, vecinos.servicios);
      const { razon, ids } = candidatosEnOrden(profesionalId, proc?.id ?? null, vecinos.matriz, vecinos.activos.filter(e => e.es_demo === f.es_demo));
      const alternativas = ids
        .filter(id =>
          estaLibre(inicio, fin, {
            citas: vecinos.citas.get(id) ?? [],
            bloqueos: vecinos.bloqueos.get(id) ?? [],
            franjas: vecinos.franjas.get(id) ?? [],
          }),
        )
        .map(id => ({ profesionalId: id, nombre: vecinos.nombre.get(id) ?? '' }));
      return {
        citaId: f.id,
        inicio: inicio.toISOString(),
        fin: fin.toISOString(),
        tipo: f.tipo,
        motivo: f.motivo,
        estado: f.estado,
        clienteNombre: puedeVer(f.cliente_id) ? this.nombreCliente(f) : null,
        servicio: proc?.nombre ?? null,
        razonAlternativas: razon,
        alternativas,
        dejada: f.nota_bloqueo !== null,
        avisoCliente: (({ posible, motivo }) => ({ posible, motivo }))(this.confirmaciones.puedeAvisarCambio(f)),
      };
    });
    return { total: citas.length, citas };
  }

  /**
   * Qué hacer con una cita que cae en el bloqueo de su profesional. Pasarla o moverla siguen las reglas de reprogramar
   * (no a una hora pasada, sin cruzarse con otra cita) y dejan el rastro `cita_reprogramada`;
   * aquí se suma `cita_en_bloqueo_decidida` con lo que se eligió y si se avisó al cliente.
   */
  async decidir(contexto: Contexto, citaId: string, cuerpo: unknown): Promise<ResultadoCitaEnBloqueo> {
    const cuentaId = exigirCuenta(contexto);
    const pedido = leerDecision(cuerpo);
    await exigirVisible(this.db, contexto, cuentaId, 'cita', citaId);
    const leida = await this.db.query<{ profesional_id: string; inicio: Date; fin: Date; estado: EstadoCita; tipo: TipoCita; es_demo: boolean }>(
      `SELECT profesional_id, inicio, fin, estado, tipo, es_demo FROM citas WHERE id = $1 AND cuenta_id = $2`,
      [citaId, cuentaId],
    );
    const actual = leida.rows[0];
    if (!actual) throw new ErrorNoEncontrado('No encontramos esa cita.');
    // Decide sobre la cita quien puede bloquear la agenda de su profesional.
    await exigirAgendaQueAdministra(this.db, contexto, actual.profesional_id, 'Solo puedes decidir las citas de tu propia agenda.');
    const antes = { profesionalId: actual.profesional_id, inicio: new Date(actual.inicio).toISOString(), fin: new Date(actual.fin).toISOString() };

    let despues = antes;
    let aviso: ResultadoAvisoCambio = 'no_pedido';
    let mensaje: string;
    if (pedido.accion === 'dejar') {
      if (actual.estado !== 'propuesta' && actual.estado !== 'confirmada_local') {
        throw new ErrorReglaNegocio('Esa cita ya se atendió, se canceló o se liberó.');
      }
      await this.db.query(`UPDATE citas SET nota_bloqueo = $3, nota_bloqueo_en = now() WHERE id = $1 AND cuenta_id = $2`, [
        citaId,
        cuentaId,
        NOTA_CITA_DEJADA_EN_BLOQUEO,
      ]);
      mensaje = 'Se queda en su lugar, marcada para revisar.';
    } else {
      const destino =
        pedido.accion === 'otro_profesional'
          ? { inicio: antes.inicio, fin: antes.fin, profesionalId: pedido.profesionalId! }
          : { inicio: pedido.inicio!, fin: pedido.fin!, profesionalId: pedido.profesionalId ?? actual.profesional_id };
      const movida = await this.agenda.reprogramarCita(contexto, citaId, destino);
      despues = { profesionalId: movida.profesionalId, inicio: movida.inicio, fin: movida.fin };
      mensaje = pedido.accion === 'otro_profesional' ? 'Pasada al otro profesional.' : 'Movida a la nueva hora.';
      if (pedido.avisarCliente) {
        const posible = this.confirmaciones.puedeAvisarCambio(actual);
        if (!posible.posible) {
          aviso = posible.apagado ? 'apagado' : 'no_aplica';
          mensaje += ` ${posible.motivo}`;
        } else {
          const r = await this.confirmaciones.avisarCambio(cuentaId, citaId, contexto.solicitudId);
          aviso = r.resultado === 'enviado' ? 'enviado' : r.resultado === 'apagado' ? 'apagado' : r.resultado === 'omitido' ? 'no_aplica' : 'fallido';
          mensaje += aviso === 'enviado' ? ' Le escribimos al cliente con la nueva fecha y hora.' : ' No se pudo escribir al cliente: avísale por teléfono o por el chat.';
        }
      }
    }

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cita_en_bloqueo_decidida',
      recurso: 'cita',
      recursoId: citaId,
      solicitudId: contexto.solicitudId,
      antes,
      despues: { ...despues, accion: pedido.accion, avisoCliente: aviso },
    });
    return { citaId, accion: pedido.accion, aviso, mensaje };
  }

  /** Lo que hace falta para saber quién está libre: catálogo, «Quién lo atiende», profesionales, sus citas, bloqueos y horario. */
  private async contextoDeAlternativas(cuentaId: string, ausenteId: string, filas: readonly FilaCitaAfectada[]) {
    const desde = new Date(Math.min(...filas.map(f => new Date(f.inicio).getTime())));
    const hasta = new Date(Math.max(...filas.map(f => new Date(f.fin).getTime())));
    const [servicios, matriz, activos] = await Promise.all([
      this.db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND activo`, [cuentaId]),
      this.db.query<{ servicio_id: string; profesional_id: string; prioridad: number }>(
        `SELECT servicio_id, profesional_id, prioridad FROM matriz_routing WHERE cuenta_id = $1 AND activo`,
        [cuentaId],
      ),
      this.db.query<{ id: string; nombre_visible: string; es_demo: boolean }>(
        `SELECT e.id, e.nombre_visible, e.es_demo FROM profesionales e
          WHERE e.cuenta_id = $1 AND e.id <> $2 AND (${profesionalVigente('e')} OR (e.es_demo AND e.activo))`,
        [cuentaId, ausenteId],
      ),
    ]);
    const ids = activos.rows.map(e => e.id);
    const [citas, bloqueos, franjas] = await Promise.all([
      this.db.query<{ profesional_id: string; inicio: Date; fin: Date }>(
        `SELECT profesional_id, inicio, fin FROM citas
          WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[]) AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN}
            AND inicio < $4 AND fin > $3`,
        [cuentaId, ids, desde, hasta],
      ),
      this.db.query<{ profesional_id: string; clase: 'puntual' | 'semanal'; inicio: Date | null; fin: Date | null; dia_semana: number | null; hora_inicio: string | null; hora_fin: string | null }>(
        `SELECT profesional_id, clase, inicio, fin, dia_semana, hora_inicio::text, hora_fin::text FROM bloqueos_profesional
          WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[]) AND (clase = 'semanal' OR (inicio < $4 AND fin > $3))`,
        [cuentaId, ids, desde, hasta],
      ),
      this.db.query<{ profesional_id: string; dia_semana: number; hora_inicio: string; hora_fin: string }>(
        `SELECT profesional_id, dia_semana, hora_inicio::text, hora_fin::text FROM disponibilidad WHERE cuenta_id = $1 AND profesional_id = ANY($2::uuid[])`,
        [cuentaId, ids],
      ),
    ]);
    const agrupar = <T>(lista: readonly { profesional_id: string }[], mapa: (f: never) => T) => {
      const salida = new Map<string, T[]>();
      for (const f of lista) salida.set(f.profesional_id, [...(salida.get(f.profesional_id) ?? []), mapa(f as never)]);
      return salida;
    };
    return {
      servicios: servicios.rows,
      matriz: matriz.rows.map(m => ({ servicioId: m.servicio_id, profesionalId: m.profesional_id, prioridad: Number(m.prioridad) })),
      activos: activos.rows.map(e => ({ id: e.id, nombre: e.nombre_visible, es_demo: e.es_demo })),
      nombre: new Map(activos.rows.map(e => [e.id, e.nombre_visible])),
      citas: agrupar(citas.rows, (f: { inicio: Date; fin: Date }) => ({ inicio: new Date(f.inicio), fin: new Date(f.fin) })),
      bloqueos: agrupar(bloqueos.rows, (f: { clase: 'puntual' | 'semanal'; inicio: Date | null; fin: Date | null; dia_semana: number | null; hora_inicio: string | null; hora_fin: string | null }): BloqueoGuardado => ({
        clase: f.clase,
        inicio: f.inicio ? new Date(f.inicio) : null,
        fin: f.fin ? new Date(f.fin) : null,
        diaSemana: f.dia_semana === null ? null : Number(f.dia_semana),
        horaInicio: f.hora_inicio,
        horaFin: f.hora_fin,
      })),
      franjas: agrupar(franjas.rows, (f: { dia_semana: number; hora_inicio: string; hora_fin: string }) => ({
        diaSemana: Number(f.dia_semana),
        horaInicio: f.hora_inicio.slice(0, 5),
        horaFin: f.hora_fin.slice(0, 5),
      })),
    };
  }

  private nombreCliente(fila: { nombres_cifrado: string | null; primer_apellido_cifrado: string | null; segundo_apellido_cifrado: string | null }): string {
    return [this.cifrador.abrir(fila.nombres_cifrado), this.cifrador.abrir(fila.primer_apellido_cifrado), this.cifrador.abrir(fila.segundo_apellido_cifrado)]
      .filter(Boolean)
      .join(' ');
  }
}

/** La decisión sobre una cita: qué hacer, con quién, a qué hora y si se avisa al cliente. */
function leerDecision(cuerpo: unknown): { accion: AccionCitaEnBloqueo; profesionalId?: string; inicio?: string; fin?: string; avisarCliente: boolean } {
  const o = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const accion = o.accion;
  if (typeof accion !== 'string' || !(ACCIONES_CITA_EN_BLOQUEO as readonly string[]).includes(accion)) {
    throw new ErrorValidacion('Elige qué hacer con la cita.', [{ campo: 'accion', mensaje: `Usa: ${ACCIONES_CITA_EN_BLOQUEO.join(', ')}.` }]);
  }
  const profesionalId = o.profesionalId === undefined || o.profesionalId === null || o.profesionalId === '' ? undefined : o.profesionalId;
  if (profesionalId !== undefined && (typeof profesionalId !== 'string' || !ES_UUID.test(profesionalId))) {
    throw new ErrorValidacion('Revisa el profesional.', [{ campo: 'profesionalId', mensaje: 'Identificador no válido.' }]);
  }
  if (accion === 'otro_profesional' && !profesionalId) {
    throw new ErrorValidacion('Elige a quién pasarla.', [{ campo: 'profesionalId', mensaje: 'Elige un profesional.' }]);
  }
  let inicio: string | undefined;
  let fin: string | undefined;
  if (accion === 'otro_horario') {
    const i = typeof o.inicio === 'string' ? Date.parse(o.inicio) : NaN;
    const f = typeof o.fin === 'string' ? Date.parse(o.fin) : NaN;
    if (Number.isNaN(i) || Number.isNaN(f)) throw new ErrorValidacion('Elige la nueva hora.', [{ campo: 'inicio', mensaje: 'Fecha y hora de inicio y de fin.' }]);
    if (f <= i) throw new ErrorValidacion('Revisa la nueva hora.', [{ campo: 'fin', mensaje: 'El fin va después del inicio.' }]);
    inicio = new Date(i).toISOString();
    fin = new Date(f).toISOString();
  }
  const avisarCliente = o.avisarCliente === true;
  return { accion: accion as AccionCitaEnBloqueo, ...(profesionalId ? { profesionalId: profesionalId as string } : {}), ...(inicio ? { inicio, fin } : {}), avisarCliente };
}
