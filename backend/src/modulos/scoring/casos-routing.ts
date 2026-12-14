import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import type {
  ContextoEscalamiento as ContextoEscalamientoVista,
  FilaMatrizRouting as FilaMatrizVista,
  LeadSinRouting as LeadSinRoutingVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoDeRuta, exigirVisible, sqlPropio } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { SLA_MINUTOS_POR_DEFECTO, venceSlaEn } from './motor-scoring';

/**
 * La forma de estas respuestas vive en `contratos/` para que el panel y la API
 * no puedan discrepar: si cambia allí, el panel deja de compilar.
 */
export type FilaMatriz = FilaMatrizVista;
export type LeadSinRouting = LeadSinRoutingVista;
export type ContextoEscalamiento = ContextoEscalamientoVista;

/**
 * Routing de leads por especialidad y notificación-contexto al
 * escalar.
 *
 * La matriz servicio→profesional la edita el negocio: quién atiende qué
 * es una decisión negocio, no una constante del código. Lo que no tiene
 * cobertura no se reparte al azar ni se esconde: cae en una cola visible, y
 * por eso `colaSinRouting()` distingue si falta el servicio o falta quien
 * lo atienda, que son dos problemas distintos para el negocio.
 */
@Injectable()
export class CasosRouting {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
  ) {}

  /** Matriz servicio → profesionales habilitados. */
  async matriz(contexto: Contexto): Promise<{ items: FilaMatriz[] }> {
    return { items: await this.filasMatriz(exigirCuenta(contexto)) };
  }

  /**
   * Los profesionales de UN servicio, en su orden: lo que enseña la ficha en «Servicios». Sale de
   * la misma consulta que la matriz; aquí, también si el servicio está inactivo. Solo lee.
   */
  async profesionalesDe(contexto: Contexto, servicioId: string): Promise<FilaMatriz> {
    const fila = (await this.filasMatriz(exigirCuenta(contexto), servicioId))[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese servicio.');
    return fila;
  }

  /** Las filas de la matriz: las de los servicios activos o, con `servicioId`, la de ese. */
  private async filasMatriz(cuentaId: string, servicioId?: string): Promise<FilaMatriz[]> {
    const consulta = await this.db.query<{
      servicio_id: string;
      servicio: string;
      profesional_id: string | null;
      profesional: string | null;
      prioridad: number | null;
    }>(
      `SELECT p.id AS servicio_id, p.nombre AS servicio,
              e.id AS profesional_id, e.nombre_visible AS profesional, m.prioridad
       FROM servicios p
       LEFT JOIN matriz_routing m ON m.servicio_id = p.id AND m.activo
       LEFT JOIN profesionales e ON e.id = m.profesional_id
       WHERE p.cuenta_id = $1 AND (CASE WHEN $2::uuid IS NULL THEN p.activo ELSE p.id = $2::uuid END)
       ORDER BY p.nombre, m.prioridad NULLS LAST`,
      [cuentaId, servicioId ?? null],
    );

    const porServicio = new Map<string, FilaMatriz>();
    for (const fila of consulta.rows) {
      let entrada = porServicio.get(fila.servicio_id);
      if (!entrada) {
        entrada = {
          servicioId: fila.servicio_id,
          servicio: fila.servicio,
          profesionales: [],
        };
        porServicio.set(fila.servicio_id, entrada);
      }
      if (fila.profesional_id && fila.profesional) {
        entrada.profesionales.push({
          profesionalId: fila.profesional_id,
          nombre: fila.profesional,
          prioridad: fila.prioridad ?? 1,
        });
      }
    }
    return [...porServicio.values()];
  }

  /** Cambia quién atiende un servicio, sin tocar código. */
  async asignarMatriz(contexto: Contexto, cuerpo: unknown): Promise<{ items: FilaMatriz[] }> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerMatriz(cuerpo);

    // Se comprueba que ambos sean de esta cuenta antes de escribir: sin esto,
    // un negocio podría enrutar sus servicios a un profesional ajeno.
    const servicio = await this.db.query(
      `SELECT id FROM servicios WHERE id = $1 AND cuenta_id = $2`,
      [datos.servicioId, cuentaId],
    );
    if ((servicio.rowCount ?? 0) === 0) {
      throw new ErrorNoEncontrado('No encontramos ese servicio.');
    }

    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM matriz_routing WHERE servicio_id = $1`, [
        datos.servicioId,
      ]);
      for (const [indice, profesionalId] of datos.profesionales.entries()) {
        const propio = await cliente.query(
          `SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
          [profesionalId, cuentaId],
        );
        if ((propio.rowCount ?? 0) === 0) {
          throw new ErrorNoEncontrado('No encontramos ese profesional.');
        }
        await cliente.query(
          `INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id, prioridad)
           VALUES ($1,$2,$3,$4,$5)`,
          [randomUUID(), cuentaId, datos.servicioId, profesionalId, indice + 1],
        );
      }
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'routing_configurado',
      recurso: 'servicio',
      recursoId: datos.servicioId,
      solicitudId: contexto.solicitudId,
      despues: { profesionales: datos.profesionales },
    });

    // Reenrutar de inmediato: si no, la matriz nueva no se aplica a lo que ya
    // estaba esperando.
    await this.reenrutar(contexto);
    return this.matriz(contexto);
  }

  /**
   * Asigna profesional a los leads abiertos según la matriz.
   *
   * La preferencia manifestada por el cliente manda sobre la matriz: si dijo
   * «solo con el profesional Marcos», se respeta aunque la matriz proponga a otra
   * persona.
   */
  async reenrutar(contexto: Contexto): Promise<{ enrutados: number; sinRouting: number }> {
    return this.reenrutarCuenta(exigirCuenta(contexto));
  }

  /**
   * El cuerpo de `reenrutar`, sin exigir un `Contexto`: lo usa el recálculo
   * de scoring (manual y automático) para reenrutar con el servicio
   * recién derivado.
   *
   * `telefonosHash`, si se da, acota a esos leads (por `telefono_hash`): lo
   * usa el recálculo automático por cambios del sincronizador de Chatwoot,
   * para no reenrutar TODA la cuenta por una sola conversación que cambió
   * (corrección de la auditoría independiente de P2). El botón manual y el
   * recálculo manual siguen sin filtro, sobre toda la cuenta.
   */
  async reenrutarCuenta(cuentaId: string, telefonosHash?: readonly string[]): Promise<{ enrutados: number; sinRouting: number }> {
    const acotar = telefonosHash !== undefined;
    if (acotar && telefonosHash!.length === 0) return { enrutados: 0, sinRouting: 0 };
    const leads = await this.db.query<{
      id: string;
      servicio_interes_id: string | null;
      profesional_preferido_id: string | null;
    }>(
      `SELECT id, servicio_interes_id, profesional_preferido_id
       FROM leads
       WHERE cuenta_id = $1 AND estado <> 'convertido'
         AND ($2::text[] IS NULL OR telefono_hash = ANY($2::text[]))
       LIMIT 500`,
      [cuentaId, acotar ? telefonosHash : null],
    );

    let enrutados = 0;
    let sinRouting = 0;
    for (const lead of leads.rows) {
      const asignado = await this.profesionalPara(
        cuentaId,
        lead.servicio_interes_id,
        lead.profesional_preferido_id,
      );
      // Solo si el profesional cambia (corrección del PR #1): reescribir el
      // mismo valor dispara `leads_touch` (001) y movía `actualizado_en` de
      // todos los leads abiertos en cada recálculo, como si alguien los
      // hubiera tocado.
      await this.db.query(
        `UPDATE leads SET profesional_asignado_id = $3
          WHERE id = $1 AND cuenta_id = $2 AND profesional_asignado_id IS DISTINCT FROM $3::uuid`,
        [lead.id, cuentaId, asignado],
      );
      if (asignado) enrutados += 1;
      else sinRouting += 1;
    }
    return { enrutados, sinRouting };
  }

  /**
   * Cola de leads que nadie tiene asignado. Es visible a propósito: un lead
   * sin dueño es un lead que nadie atiende.
   */
  async colaSinRouting(contexto: Contexto): Promise<{ items: LeadSinRouting[] }> {
    const cuentaId = exigirCuenta(contexto);
    const consulta = await this.db.query<{
      id: string;
      nombre_cifrado: string;
      servicio: string | null;
      servicio_interes_id: string | null;
      creado_en: Date;
    }>(
      `SELECT l.id, l.nombre_cifrado, l.servicio_interes_id, p.nombre AS servicio, l.creado_en
       FROM leads l
       LEFT JOIN servicios p ON p.id = l.servicio_interes_id
       WHERE l.cuenta_id = $1 AND l.estado <> 'convertido' AND l.profesional_asignado_id IS NULL
       ORDER BY l.creado_en
       LIMIT 200`,
      [cuentaId],
    );

    return {
      items: consulta.rows.map(fila => ({
        leadId: fila.id,
        nombre: this.cifrador.descifrar(fila.nombre_cifrado),
        servicio: fila.servicio,
        // Dos problemas distintos para el negocio: o no sabemos qué quiere, o
        // sabemos qué quiere y nadie lo atiende.
        motivo: fila.servicio_interes_id ? 'sin_cobertura' : 'sin_servicio',
        creadoEn: fila.creado_en.toISOString(),
      })),
    };
  }

  /**
   * Registra la preferencia de profesional del lead.
   *
   * Es un dato del cliente, no una sugerencia del sistema: manda sobre la
   * matriz y persiste hasta que ella diga otra cosa.
   */
  async fijarPreferencia(
    contexto: Contexto,
    leadId: string,
    cuerpo: unknown,
  ): Promise<{ profesionalAsignadoId: string | null }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);
    const datos = this.leerPreferencia(cuerpo);

    const lead = await this.db.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1 AND cuenta_id = $2`,
      [leadId, cuentaId],
    );
    if ((lead.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese lead.');

    if (datos.profesionalId) {
      const propio = await this.db.query(
        `SELECT id FROM profesionales WHERE id = $1 AND cuenta_id = $2`,
        [datos.profesionalId, cuentaId],
      );
      if ((propio.rowCount ?? 0) === 0) {
        throw new ErrorNoEncontrado('No encontramos ese profesional.');
      }
    }

    const asignado = await this.profesionalPara(
      cuentaId,
      datos.servicioId ?? lead.rows[0]?.servicio_interes_id ?? null,
      datos.profesionalId,
    );

    await this.db.query(
      `UPDATE leads
       SET profesional_preferido_id = $3,
           servicio_interes_id = coalesce($4, servicio_interes_id),
           profesional_asignado_id = $5
       WHERE id = $1 AND cuenta_id = $2`,
      [leadId, cuentaId, datos.profesionalId, datos.servicioId, asignado],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_preferencia_fijada',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: contexto.solicitudId,
      despues: {
        profesionalPreferidoId: datos.profesionalId,
        servicioId: datos.servicioId,
      },
    });

    return { profesionalAsignadoId: asignado };
  }

  /**
   * Prepara y guarda la notificación-contexto al escalar a una persona
   * .
   *
   * Se guarda en lugar de recalcularse para poder auditar qué contexto se le
   * entregó a quien atendió.
   */
  async escalar(contexto: Contexto, leadId: string): Promise<ContextoEscalamiento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);

    const consulta = await this.db.query<{
      id: string;
      nombre_cifrado: string;
      telefono_cifrado: string;
      canal: string;
      notas: string | null;
      utm_origen: string | null;
      utm_campana: string | null;
      creado_en: Date;
      primera_respuesta_en: Date | null;
      servicio: string | null;
      profesional_asignado_id: string | null;
      usuario_id: string | null;
      profesional: string | null;
      score: number | null;
      nivel: string | null;
      sla_min: number;
    }>(
      `SELECT l.id, l.nombre_cifrado, l.telefono_cifrado, l.canal, l.notas,
              l.utm_origen, l.utm_campana, l.creado_en, l.primera_respuesta_en,
              p.nombre AS servicio, l.profesional_asignado_id,
              e.usuario_id, e.nombre_visible AS profesional,
              s.score, s.nivel,
              coalesce(u.sla_primera_respuesta_min, $3::int) AS sla_min
       FROM leads l
       LEFT JOIN servicios p ON p.id = l.servicio_interes_id
       LEFT JOIN profesionales e ON e.id = l.profesional_asignado_id
       LEFT JOIN lead_scores s ON s.lead_id = l.id
       LEFT JOIN umbrales_scoring u ON u.cuenta_id = l.cuenta_id
       WHERE l.id = $1 AND l.cuenta_id = $2`,
      [leadId, cuentaId, SLA_MINUTOS_POR_DEFECTO],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese lead.');

    // La regla del SLA es la de `motor-scoring.ts` (T1): sin copia aquí.
    const venceEn = venceSlaEn(fila.creado_en, fila.primera_respuesta_en, fila.sla_min);
    // El resumen sale de lo que escribió el cliente, recortado. No lo redacta
    // ningún modelo, así que la marca va en false: decir que algo
    // es de IA cuando no lo es confunde tanto como callarlo cuando sí lo es.
    const resumen = (fila.notas ?? '').trim().slice(0, 400);

    const contextoEntregado: ContextoEscalamiento = {
      leadId: fila.id,
      nombre: this.cifrador.descifrar(fila.nombre_cifrado),
      telefono: this.cifrador.descifrar(fila.telefono_cifrado),
      canal: fila.canal,
      servicio: fila.servicio,
      nivel: fila.nivel ?? 'frio',
      score: fila.score ?? 0,
      origen: fila.utm_origen,
      campana: fila.utm_campana,
      resumen: resumen.length > 0 ? resumen : 'Sin mensajes registrados todavía.',
      resumenGeneradoPorIa: false,
      venceEn: venceEn === null ? null : venceEn.toISOString(),
      destinatario:
        fila.usuario_id && fila.profesional
          ? { id: fila.usuario_id, nombre: fila.profesional }
          : null,
    };

    await this.db.query(
      `INSERT INTO notificaciones_escalamiento
         (id, cuenta_id, lead_id, destinatario_id, contexto, resumen_generado_por_ia, vence_en)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`,
      [
        randomUUID(),
        cuentaId,
        leadId,
        fila.usuario_id,
        JSON.stringify(contextoEntregado),
        false,
        contextoEntregado.venceEn,
      ],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_escalado',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: contexto.solicitudId,
      despues: { destinatarioId: fila.usuario_id, venceEn: contextoEntregado.venceEn },
    });

    return contextoEntregado;
  }

  /** Notificaciones de escalamiento sin leer del usuario actual, de los leads que ve (`ambito-propios.ts`). */
  async pendientes(contexto: Contexto): Promise<{ items: ContextoEscalamiento[] }> {
    const cuentaId = exigirCuenta(contexto);
    const ambito = await ambitoDeRuta(this.db, contexto, ['lead:leer']);
    const consulta = await this.db.query<{ contexto: ContextoEscalamiento }>(
      `SELECT n.contexto FROM notificaciones_escalamiento n
       WHERE n.cuenta_id = $1 AND n.leida_en IS NULL
         AND (n.destinatario_id = $2 OR n.destinatario_id IS NULL)
         AND ($3::boolean OR EXISTS (SELECT 1 FROM leads l WHERE l.cuenta_id = $1 AND l.id::text = n.contexto->>'leadId'
                                       AND ${sqlPropio('lead', 'l', '$1', '$2::uuid')}))
       ORDER BY n.creado_en DESC LIMIT 50`,
      [cuentaId, contexto.actor.id, ambito === 'todos'],
    );
    return { items: consulta.rows.map(fila => fila.contexto) };
  }

  /**
   * Profesional que debe atender, con la preferencia por encima de la matriz.
   * Devuelve null cuando nadie tiene cobertura: eso es «sin routing».
   */
  private async profesionalPara(
    cuentaId: string,
    servicioId: string | null,
    preferidoId: string | null,
  ): Promise<string | null> {
    // La preferencia del cliente manda: si pidió a alguien concreto, se
    // respeta aunque la matriz proponga a otra persona.
    if (preferidoId) return preferidoId;
    if (!servicioId) return null;

    const consulta = await this.db.query<{ profesional_id: string }>(
      `SELECT profesional_id FROM matriz_routing
       WHERE cuenta_id = $1 AND servicio_id = $2 AND activo
       ORDER BY prioridad LIMIT 1`,
      [cuentaId, servicioId],
    );
    return consulta.rows[0]?.profesional_id ?? null;
  }

  private leerMatriz(cuerpo: unknown): { servicioId: string; profesionales: string[] } {
    const origen = this.objeto(cuerpo);
    const servicioId = typeof origen.servicioId === 'string' ? origen.servicioId : '';
    const crudos = Array.isArray(origen.profesionales) ? origen.profesionales : [];
    const profesionales = crudos.filter((valor): valor is string => typeof valor === 'string');
    const detalles: { campo: string; mensaje: string }[] = [];
    if (!servicioId) {
      detalles.push({ campo: 'servicioId', mensaje: 'Indica el servicio.' });
    }
    if (profesionales.length !== crudos.length) {
      detalles.push({ campo: 'profesionales', mensaje: 'Lista de identificadores.' });
    }
    // Una lista vacía es válida: significa «este servicio se queda sin
    // cobertura», que es una decisión legítima y visible en la cola.
    if (new Set(profesionales).size !== profesionales.length) {
      detalles.push({ campo: 'profesionales', mensaje: 'No repitas profesionales.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el routing.', detalles);
    return { servicioId, profesionales };
  }

  private leerPreferencia(cuerpo: unknown): {
    profesionalId: string | null;
    servicioId: string | null;
  } {
    const origen = this.objeto(cuerpo);
    const profesionalId =
      typeof origen.profesionalId === 'string' && origen.profesionalId.length > 0
        ? origen.profesionalId
        : null;
    const servicioId =
      typeof origen.servicioId === 'string' && origen.servicioId.length > 0
        ? origen.servicioId
        : null;
    return { profesionalId, servicioId };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}
