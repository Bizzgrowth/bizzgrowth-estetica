import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import {
  ESTADOS_POSIBLE_CLIENTE,
  textoMotivoPosibleCliente,
  type EstadoPosibleCliente,
  type ListaPosiblesClientes,
  type PosibleClienteVista,
  type ResultadoDescartePosibleCliente,
  type ResultadoPasoACliente,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { ambitoEfectivo, puedeEfectivo } from '../../nucleo/guardia';
import { CasosCrm } from '../crm/casos-crm';
import { type MensajesConversacion, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { filtroPropios, sqlPropio } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { busquedaPosiblesEncendida, juntarMotivos, senalesDeMensaje, type MotivoGuardado } from './reglas-posibles-clientes';

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** Filas por consulta del panel: la semilla de Chatwoot son decenas, no miles. */
const TOPE = 300;

interface FilaPosible {
  id: string;
  lead_id: string;
  motivos: unknown;
  estado: EstadoPosibleCliente;
  detectado_en: Date;
  resuelto_en: Date | null;
  resuelto_por_nombre: string | null;
  cliente_id: string | null;
  nombre_cifrado: string | null;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
}

/**
 * «Posibles clientes» (lista única fila 63).
 *
 * - **Detectar** (`registrar`): con la búsqueda encendida (interruptor `posibles_clientes`), cada pasada del sincronizador de Chatwoot trae
 *   los mensajes nuevos de la persona y de las asesoras; si uno tiene una señal (`reglas-posibles-clientes.ts`) y la
 *   conversación es de un lead que aún no es cliente, ese lead queda «propuesto» con la señal, la fecha y la
 *   conversación. **Nunca el texto.** Repetible e idempotente: al arrancar se releen todas las conversaciones y vuelven
 *   a dar lo mismo. Un descarte se queda; un lead ya convertido no se propone.
 * - **Revisar** (panel, Clientes): la lista con el motivo («La asesora confirmó su cita el …»). Ver pide Clientes y
 *   Leads (`cliente:leer` en la ruta y `lead:leer` aquí): quien no tiene Leads no puede pasar a nadie. Con Leads «solo
 *   los suyos» (la asesora), solo los leads que tiene asignados.
 * **Pasar a cliente** (`pasar`): la misma y única lógica de (`CasosCrm.pasarAClienteDe`, origen
 *   `posibles`): une sin duplicar, no inventa datos y, si faltan nombres, apellido o celular, responde 422 con lo que
 *   falta y la propuesta sigue ahí. **Descartar** (`descartar`): no vuelve a salir.
 * Nada se convierte solo: ninguna de las dos cosas la hace el CRM por su cuenta.
 */
@Injectable()
export class CasosPosiblesClientes implements OnModuleInit {
  private readonly log = new Logger('PosiblesClientes');
  /** Los registros van en fila: el oyente del sincronizador no espera. */
  private cola: Promise<unknown> = Promise.resolve();
  private cuentaCache: { id: string | null; expira: number } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'abrir'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosCrm) private readonly crm: Pick<CasosCrm, 'pasarAClienteDe'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'alMensajesConversacion' | 'estado'> | null,
  ) {}

  onModuleInit(): void {
    // Escucha siempre (es barato) y mira el interruptor con cada lectura: el negocio lo cambia sin reiniciar nada.
    this.sincronizador?.alMensajesConversacion(lectura => {
      if (!busquedaPosiblesEncendida()) return;
      this.cola = this.cola
        .then(() => this.registrar(lectura))
        .catch(error => this.log.warn(`No se pudo registrar un posible cliente: ${error instanceof Error ? error.message : String(error)}`));
    });
  }

  /** Espera a que se registre lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.cola;
  }

  //*************************************************//
  //****  Detectar                               ****//
  //*************************************************//

  /**
   * Las señales de una lectura del sincronizador. Devuelve cuántos leads quedaron con una señal nueva o más reciente.
   * Sin señales, sin identidad o sin lead: nada (ni una consulta a la base si no hay señales).
   */
  async registrar(lectura: MensajesConversacion, cuentaIdDada?: string): Promise<number> {
    if (!lectura.identidadHash || lectura.mensajes.length === 0) return 0;
    const nuevos: MotivoGuardado[] = [];
    for (const m of lectura.mensajes) {
      for (const senal of senalesDeMensaje(m)) {
        nuevos.push({ senal, en: new Date(m.en).toISOString(), conversacion: lectura.conversacionId });
      }
    }
    if (nuevos.length === 0) return 0;
    const cuentaId = cuentaIdDada ?? (await this.cuentaDeChatwoot());
    if (!cuentaId) return 0;

    // El lead de esa identidad (su celular o, por Instagram y Facebook, su contacto de Chatwoot), si aún no es cliente.
    const lead = (
      await this.db.query<{ id: string }>(
        `SELECT l.id FROM leads l
          WHERE l.cuenta_id = $1 AND NOT l.es_demo AND l.cliente_id IS NULL AND l.estado <> 'convertido'
            AND (l.telefono_hash = $2
                 OR l.id IN (SELECT i.lead_id FROM leads_identidades i WHERE i.cuenta_id = $1 AND i.identidad_hash = $2))
            AND NOT EXISTS (SELECT 1 FROM clientes p WHERE p.cuenta_id = $1 AND p.telefono_hash = $2)
          ORDER BY l.creado_en DESC LIMIT 1`,
        [cuentaId, lectura.identidadHash],
      )
    ).rows[0];
    if (!lead) return 0;

    return this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO posibles_clientes (id, cuenta_id, lead_id) VALUES ($1, $2, $3) ON CONFLICT (cuenta_id, lead_id) DO NOTHING`,
        [randomUUID(), cuentaId, lead.id],
      );
      const fila = (
        await cliente.query<{ id: string; motivos: unknown; estado: EstadoPosibleCliente }>(
          `SELECT id, motivos, estado FROM posibles_clientes WHERE cuenta_id = $1 AND lead_id = $2 FOR UPDATE`,
          [cuentaId, lead.id],
        )
      ).rows[0]!;
      const guardados = Array.isArray(fila.motivos) ? fila.motivos : [];
      const juntos = juntarMotivos(guardados, nuevos);
      if (JSON.stringify(juntos) === JSON.stringify(juntarMotivos(guardados, []))) return 0;
      await cliente.query(`UPDATE posibles_clientes SET motivos = $2::jsonb, actualizado_en = now() WHERE id = $1`, [fila.id, JSON.stringify(juntos)]);
      return 1;
    });
  }

  //*************************************************//
  //****  Panel                                  ****//
  //*************************************************//

  /** `GET /api/posibles-clientes?estado=propuesto|convertido|descartado` (por defecto, los que esperan revisión). */
  async listar(contexto: Contexto, query: Record<string, unknown> = {}): Promise<ListaPosiblesClientes> {
    const cuentaId = exigirCuenta(contexto);
    const soloSuyos = await this.exigirLeads(contexto);
    const estado = this.leerEstado(query.estado);
    const condicionLead = filtroPropios('lead', soloSuyos ? 'propios' : 'todos', 'l', '$1', '$3::uuid');
    const parametros = [cuentaId, estado, contexto.actor.id];
    const filas = await this.db.query<FilaPosible>(
      `SELECT pp.id, pp.lead_id, pp.motivos, pp.estado, pp.detectado_en, pp.resuelto_en, pp.cliente_id,
              u.nombre_completo AS resuelto_por_nombre,
              l.nombre_cifrado, l.nombres_cifrado, l.primer_apellido_cifrado
         FROM posibles_clientes pp
         JOIN leads l ON l.id = pp.lead_id
         LEFT JOIN usuarios u ON u.id = pp.resuelto_por
        WHERE pp.cuenta_id = $1 AND pp.estado = $2 ${condicionLead}
          AND jsonb_array_length(pp.motivos) > 0
          AND ($2 <> 'propuesto' OR l.cliente_id IS NULL)
        ORDER BY coalesce(pp.resuelto_en, pp.detectado_en) DESC, pp.id
        LIMIT ${TOPE}`,
      parametros,
    );
    const porRevisar = (
      await this.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM posibles_clientes pp JOIN leads l ON l.id = pp.lead_id
          WHERE pp.cuenta_id = $1 AND pp.estado = 'propuesto' AND l.cliente_id IS NULL AND jsonb_array_length(pp.motivos) > 0
            ${filtroPropios('lead', soloSuyos ? 'propios' : 'todos', 'l', '$1', '$2::uuid')}`,
        [cuentaId, contexto.actor.id],
      )
    ).rows[0]?.n;
    const cuentaChatwoot = this.sincronizador?.estado?.().cuentaChatwoot;
    return {
      items: filas.rows.map(f => this.vista(f)),
      porRevisar: Number(porRevisar ?? 0),
      busquedaEncendida: busquedaPosiblesEncendida(),
      cuentaChatwoot: cuentaChatwoot === undefined || cuentaChatwoot === null ? null : String(cuentaChatwoot),
    };
  }

  /**
   * «Pasar a cliente»: la lógica única de. Si faltan datos, 422 con lo que falta (la propuesta sigue). Si
   * otra persona ya lo pasó por otro camino, queda como convertido sin crear nada.
   */
  async pasar(contexto: Contexto, id: string): Promise<ResultadoPasoACliente> {
    const cuentaId = exigirCuenta(contexto);
    const soloSuyos = await this.exigirLeads(contexto);
    const fila = await this.propuesta(cuentaId, id, soloSuyos ? contexto.actor.id : null);
    // Como «Pasar a cliente» en Leads: con ámbito «propios», un lead sin asesora se toma antes.
    if (soloSuyos && fila.asignado_a !== contexto.actor.id) {
      throw new ErrorConflicto('Este lead no está a tu cargo: asígnatelo para pasarlo a cliente.', [{ campo: 'asesora', mensaje: 'Sin asesora a cargo.' }]);
    }
    const resultado = await this.crm.pasarAClienteDe(
      { cuentaId, actorId: contexto.actor.id, solicitudId: contexto.solicitudId, origen: 'posibles', detalle: { posibleClienteId: id } },
      fila.lead_id,
    );
    await this.db.query(
      `UPDATE posibles_clientes SET estado = 'convertido', resuelto_en = now(), resuelto_por = $3, cliente_id = $4, actualizado_en = now()
        WHERE id = $1 AND cuenta_id = $2 AND estado = 'propuesto'`,
      [id, cuentaId, contexto.actor.id, resultado.clienteId],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'posible_cliente_convertido',
      recurso: 'lead',
      recursoId: fila.lead_id,
      solicitudId: contexto.solicitudId,
      despues: { posibleClienteId: id, clienteId: resultado.clienteId, resultado: resultado.resultado },
    });
    return resultado;
  }

  /** «Descartar»: no es cliente (o no se puede saber). No vuelve a salir aunque aparezcan otras señales. */
  async descartar(contexto: Contexto, id: string): Promise<ResultadoDescartePosibleCliente> {
    const cuentaId = exigirCuenta(contexto);
    const soloSuyos = await this.exigirLeads(contexto);
    const fila = await this.propuesta(cuentaId, id, soloSuyos ? contexto.actor.id : null);
    await this.db.query(
      `UPDATE posibles_clientes SET estado = 'descartado', resuelto_en = now(), resuelto_por = $3, actualizado_en = now()
        WHERE id = $1 AND cuenta_id = $2 AND estado = 'propuesto'`,
      [id, cuentaId, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'posible_cliente_descartado',
      recurso: 'lead',
      recursoId: fila.lead_id,
      solicitudId: contexto.solicitudId,
      despues: { posibleClienteId: id },
    });
    return { id, estado: 'descartado' };
  }

  //*************************************************//
  //****  Apoyo                                  ****//
  //*************************************************//

  /**
   * Además de Clientes (la ruta), el módulo Leads: quien no tiene Leads no ve ni pasa a nadie (el botón del panel pide
   * lo mismo). Devuelve si su Leads es «solo los suyos».
   */
  private async exigirLeads(contexto: Contexto): Promise<boolean> {
    if (!(await puedeEfectivo(this.db, contexto, 'lead:leer'))) {
      throw new ErrorProhibido('Los posibles clientes son leads: pide el acceso a Leads a quien administra el CRM.');
    }
    return (await ambitoEfectivo(this.db, contexto, 'lead:leer')) === 'propios';
  }

  /** La propuesta, si su lead se ve (`ambito-propios.ts`; `soloDe` con ámbito «propios»). Si no, 404. */
  private async propuesta(cuentaId: string, id: string, soloDe: string | null): Promise<{ lead_id: string; asignado_a: string | null }> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese posible cliente.');
    const fila = (
      await this.db.query<{ lead_id: string; asignado_a: string | null; estado: EstadoPosibleCliente }>(
        `SELECT pp.lead_id, l.asignado_a, pp.estado FROM posibles_clientes pp JOIN leads l ON l.id = pp.lead_id
          WHERE pp.id = $1 AND pp.cuenta_id = $2 AND ($3::uuid IS NULL OR ${sqlPropio('lead', 'l', '$2', '$3::uuid')})`,
        [id, cuentaId, soloDe],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese posible cliente.');
    if (fila.estado !== 'propuesto') {
      throw new ErrorConflicto(fila.estado === 'convertido' ? 'Ya se pasó a cliente.' : 'Ya se descartó.');
    }
    return fila;
  }

  private vista(f: FilaPosible): PosibleClienteVista {
    const nombres = [this.cifrador.abrir(f.nombres_cifrado), this.cifrador.abrir(f.primer_apellido_cifrado)].filter(Boolean).join(' ').trim();
    const motivos = juntarMotivos(Array.isArray(f.motivos) ? f.motivos : [], []);
    return {
      id: f.id,
      leadId: f.lead_id,
      nombre: nombres || this.cifrador.abrir(f.nombre_cifrado)?.trim() || 'Sin nombre',
      motivos: motivos.map(m => ({ ...m, texto: textoMotivoPosibleCliente(m.senal, m.en) })),
      estado: f.estado,
      detectadoEn: new Date(f.detectado_en).toISOString(),
      resueltoEn: f.resuelto_en ? new Date(f.resuelto_en).toISOString() : null,
      resueltoPor: f.resuelto_por_nombre,
      clienteId: f.cliente_id,
    };
  }

  private leerEstado(valor: unknown): EstadoPosibleCliente {
    if (valor === undefined || valor === '') return 'propuesto';
    if (typeof valor === 'string' && (ESTADOS_POSIBLE_CLIENTE as readonly string[]).includes(valor)) return valor as EstadoPosibleCliente;
    throw new ErrorValidacion('Filtro no permitido.', [{ campo: 'estado', mensaje: `Usa: ${ESTADOS_POSIBLE_CLIENTE.join(', ')}.` }]);
  }

  /** La cuenta de Chatwoot es la cuenta activa del CRM (misma regla que `respuestas-campanas.ts`), con caché de 60 s. */
  private async cuentaDeChatwoot(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuentaCache || ahora >= this.cuentaCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaCache.id;
  }
}
