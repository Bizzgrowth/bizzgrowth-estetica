/**
 * lo común de «Quitar número» de los dos menús de líneas de Chatwoot,
 * «Números por QR» (`numeros-qr.ts`) y «Números oficiales (API de Meta)» (`numeros-oficiales.ts`). Una sola lógica para
 * lo asociado a una bandeja: qué conversaciones, contactos y leads se van, y cómo se borran. Cada menú pone lo suyo antes y
 * después (Evolution en el de QR; nada más en el oficial, porque Chatwoot quita el webhook de Meta al borrar la bandeja).
 *
 * Lo que dice el código de Chatwoot en el tag v4.17.1 (github.com/chatwoot/chatwoot, leído; «IBC» =
 * app/controllers/api/v1/accounts/inboxes_controller.rb):
 *  · `DELETE /api/v1/accounts/:id/inboxes/:inbox_id` (config/routes.rb#L83 y #L293; solo administrador,
 *    app/policies/inbox_policy.rb#L53-L55) encola `DeleteObjectJob` y contesta 200 al momento (IBC#L85-L88): el borrado
 *    es ASÍNCRONO. El job (app/jobs/delete_object_job.rb) destruye antes, por lotes, las conversaciones, los
 *    `contact_inboxes` y los eventos de informes de la bandeja (#L18-L41) y luego la bandeja; cada conversación se lleva
 *    sus mensajes (`has_many :messages, dependent: :destroy_async`, app/models/conversation.rb#L128) y la bandeja sus
 *    mensajes, miembros, webhooks y bot (app/models/inbox.rb#L64-L79). Los CONTACTOS no se borran (son de la cuenta).
 *  · Por eso el CRM borra antes los contactos que solo tienen conversaciones en esa bandeja: `GET /contacts/:id/
 *    conversations` (las 20 más recientes del contacto en cualquier bandeja, app/controllers/api/v1/accounts/contacts/
 *    conversations_controller.rb) y `DELETE /contacts/:id` (contacts_controller.rb#L100-L110: `destroy!` al momento, 422
 *    si el contacto está en línea; sus conversaciones se van con `dependent: :destroy_async`, app/models/contact.rb#L59).
 *  · Las conversaciones de la bandeja: `GET /conversations?inbox_id=…&status=all&assignee_type=all&page=n`, 25 por
 *    página (app/finders/conversation_finder.rb#L163-L166 y #L226), `data.meta.all_count` y, en cada una, `inbox_id` y
 *    `meta.sender.id` (app/views/api/v1/conversations/partials/_conversation.json.jbuilder).
 */
import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Auditor } from '../../nucleo/auditor';
import type { BaseDatos } from '../../nucleo/base-datos';
import { ErrorAplicacion } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { borrarLeadEnTransaccion } from '../crm/casos-crm';
import type { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import type { CuentaChatwoot } from './interruptores';

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});

/** Tope de páginas de conversaciones de una bandeja (25 por página): 10.000 conversaciones; más es un error, no un bucle. */
const MAX_PAGINAS_CONVERSACIONES = 400;
/** `GET /contacts/:id/conversations` trae como mucho las 20 más recientes del contacto (contacts/conversations_controller.rb). */
const TOPE_CONVERSACIONES_CONTACTO = 20;

/** 503 cuando el CRM aún no tiene leídas las conversaciones de Chatwoot (no podría saber qué leads son de otra línea). */
export class ErrorFotoNoLista extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 503;
  constructor(mensaje = 'El CRM todavía no ha leído las conversaciones de Chatwoot. Vuelve a intentarlo en un minuto.') {
    super(mensaje);
  }
}

export type EstadoPaso = 'hecho' | 'ya_estaba' | 'fallo' | 'pendiente';

/**
 * quién quita una línea, para la auditoría: una persona de Chatwoot (su id, desde los menús de Chatwoot) o un
 * usuario del CRM (desde «Conexiones», con el permiso `conexiones:administrar`).
 */
export interface QuienQuita {
  chatwootUsuarioId: number | null;
  actorId: string | null;
}

/** Un id de Chatwoot suelto (lo que pasaban antes los menús) o un {@link QuienQuita}. Pura. */
export const comoQuien = (q: number | QuienQuita): QuienQuita => (typeof q === 'number' ? { chatwootUsuarioId: q, actorId: null } : q);
/** Para el registro: «usuario 7 de Chatwoot», «usuario <uuid> del CRM» o, sin ninguno, «el vigilante». Sin nombres. Pura. */
export const textoQuien = (q: QuienQuita): string =>
  q.actorId ? `usuario ${q.actorId} del CRM` : q.chatwootUsuarioId === null ? 'el vigilante' : `usuario ${q.chatwootUsuarioId} de Chatwoot`;

/** Lo que el CRM sabe de una conversación de Chatwoot (la foto del sincronizador), para decidir qué lead es de otra línea. */
export interface ConversacionDeFoto {
  bandejaId: number;
  contactoId: number | null;
  identidadHash: string | null;
}

/**
 * de los leads que nacieron en la bandeja, los que se borran. Se queda (no se borra) el lead cuyo teléfono (su hash)
 * tiene una conversación en OTRA bandeja que lee el CRM (las líneas 4 y 6 y las demás adicionales), o cuyo contacto de
 * Chatwoot se conserva por tener conversaciones en otra bandeja. Pura.
 */
export function leadsQueSeBorran(
  candidatos: readonly { id: string; telefonoHash: string | null }[],
  bandejaId: number,
  foto: readonly ConversacionDeFoto[],
  contactosConservados: ReadonlySet<number>,
): { borrar: string[]; conservados: number } {
  const protegidos = new Set(
    foto
      .filter((c) => c.identidadHash && (c.bandejaId !== bandejaId || (c.contactoId !== null && contactosConservados.has(c.contactoId))))
      .map((c) => c.identidadHash as string),
  );
  const borrar = candidatos.filter((l) => !l.telefonoHash || !protegidos.has(l.telefonoHash)).map((l) => l.id);
  return { borrar, conservados: candidatos.length - borrar.length };
}

/** El plan: qué contactos y qué leads se borran. */
export interface PlanQuitar {
  bandejaId: number | null;
  conversaciones: number;
  contactosBorrar: number[];
  contactosConservados: number;
  leads: string[];
  leadsConservados: number;
}

/** Un quitar anterior que se quedó a medias: la bandeja y los leads que planeó. */
export interface QuitarAnterior {
  bandejaId: number | null;
  leads: string[];
}

export type PuertoFoto = Pick<SincronizadorChatwoot, 'estado' | 'todas'>;

/**
 * Las piezas de «Quitar número», con el token del CRM (`CHATWOOT_TOKEN`, de un administrador). Cada paso es idempotente:
 * un 404 al borrar es «ya no estaba».
 */
export class QuitarLinea {
  private cuentaCrm: { id: string | null; hasta: number } | null = null;

  constructor(
    private readonly cuenta: CuentaChatwoot,
    private readonly db: Pick<BaseDatos, 'query' | 'transaccion'> | undefined,
    private readonly auditor: Pick<Auditor, 'registrar'> | undefined,
    private readonly sincronizador: PuertoFoto | undefined,
    private readonly registro: Pick<Logger, 'warn'> = new Logger('QuitarLinea'),
  ) {}

  /**
   * Una llamada a la API de la cuenta que NO lanza por el código HTTP: quien llama decide (un 404 al borrar es «ya no
   * estaba»). Solo lanza (502) si Chatwoot no contesta. El cuerpo nunca va al registro.
   */
  async pedirChatwoot(metodo: 'GET' | 'DELETE' | 'POST' | 'PATCH', ruta: string, cuerpo?: unknown, tiempoMs = 20_000): Promise<{ estado: number; cuerpo: Obj }> {
    let r: Response;
    try {
      r = await fetch(`${this.cuenta.baseUrl}/api/v1/accounts/${this.cuenta.accountId}${ruta}`, {
        method: metodo,
        headers: { 'api-access-token': this.cuenta.token, Accept: 'application/json', ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        redirect: 'error',
        signal: AbortSignal.timeout(tiempoMs),
      });
    } catch {
      throw new ErrorChatwootNoDisponible('Chatwoot no responde. Vuelve a intentarlo en un momento.');
    }
    const crudo = await r.text().catch(() => '');
    let datos: Obj = {};
    try {
      datos = crudo ? o(JSON.parse(crudo)) : {};
    } catch {
      datos = {};
    }
    return { estado: r.status, cuerpo: datos };
  }

  falloChatwoot(que: string, estado: number): ErrorChatwootNoDisponible {
    this.registro.warn(`Chatwoot respondió ${estado} al ${que}`);
    return new ErrorChatwootNoDisponible(`Chatwoot respondió ${estado} al ${que}.`);
  }

  /** Las conversaciones de una bandeja (todas las páginas): cuántas hay y los contactos que las tienen. */
  async conversacionesDeBandeja(bandejaId: number): Promise<{ total: number; contactos: number[] }> {
    const contactos = new Set<number>();
    let total = 0;
    for (let pagina = 1; pagina <= MAX_PAGINAS_CONVERSACIONES; pagina++) {
      const r = await this.pedirChatwoot('GET', `/conversations?inbox_id=${bandejaId}&status=all&assignee_type=all&page=${pagina}`);
      if (r.estado < 200 || r.estado >= 300) throw this.falloChatwoot('leer las conversaciones de la bandeja', r.estado);
      const datos = o(r.cuerpo.data);
      if (pagina === 1) total = Math.max(0, Math.trunc(Number(o(datos.meta).all_count)) || 0);
      const lista = Array.isArray(datos.payload) ? (datos.payload as unknown[]).map(o) : [];
      if (lista.length === 0) return { total, contactos: [...contactos] };
      for (const c of lista) {
        // Solo las de ESTA bandeja: un filtro que Chatwoot ignorara no puede llevarse contactos de otra.
        if (Number(c.inbox_id) !== bandejaId) continue;
        const id = Number(o(o(c.meta).sender).id);
        if (Number.isInteger(id) && id > 0) contactos.add(id);
      }
    }
    throw new ErrorChatwootNoDisponible('La línea tiene demasiadas conversaciones para quitarla desde aquí: no se quitó nada.');
  }

  /**
   * Si un contacto no tiene conversaciones fuera de la bandeja. `null` = el contacto ya no existe. Con 20 conversaciones
   * (el tope de Chatwoot), todas de la bandeja, no se sabe si tiene más: se conserva (cautela).
   */
  async contactoSoloEnBandeja(contactoId: number, bandejaId: number): Promise<boolean | null> {
    const r = await this.pedirChatwoot('GET', `/contacts/${contactoId}/conversations`);
    if (r.estado === 404) return null;
    if (r.estado < 200 || r.estado >= 300) throw this.falloChatwoot('leer las conversaciones de un contacto', r.estado);
    const lista = Array.isArray(r.cuerpo.payload) ? (r.cuerpo.payload as unknown[]).map(o) : [];
    if (lista.some((c) => Number(c.inbox_id) !== bandejaId)) return false;
    return lista.length < TOPE_CONVERSACIONES_CONTACTO;
  }

  /** La cuenta del CRM (hay un solo negocio: la única activa), guardada 60 s. */
  async cuentaDelCrm(): Promise<string | null> {
    if (!this.db) return null;
    const ahora = Date.now();
    if (!this.cuentaCrm || this.cuentaCrm.hasta <= ahora) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
      this.cuentaCrm = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
    }
    return this.cuentaCrm.id;
  }

  /**
   * El último `<iniciado>` de la línea (por `despues->>campo = valor`): la bandeja y los leads de un quitar que se quedó a
   * medias. Si después hubo un `<terminado>`, ya terminó: nada pendiente.
   */
  async anterior(iniciado: string, terminado: string, campo: string, valor: string): Promise<QuitarAnterior | null> {
    if (!this.db) return null;
    const fila = (
      await this.db.query<{ accion: string; despues: Obj | null }>(
        `SELECT accion, despues FROM auditoria
          WHERE accion IN ($1, $2) AND despues->>$3 = $4
          ORDER BY ocurrido_en DESC LIMIT 1`,
        [iniciado, terminado, campo, valor],
      )
    ).rows[0];
    if (!fila?.despues || fila.accion !== iniciado) return null;
    const b = Number(fila.despues.bandejaId);
    const leads = Array.isArray(fila.despues.leads) ? (fila.despues.leads as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    return { bandejaId: Number.isInteger(b) && b > 0 ? b : null, leads };
  }

  /**
   * El plan: los contactos de la bandeja que no tienen otra conversación y los leads que nacieron en ella (`utm_origen =
   * utmOrigen` y su `lead_creado` con esa bandeja) sin actividad en otra línea (`leadsQueSeBorran`). Sin la bandeja en
   * Chatwoot (un quitar anterior ya la borró): los leads de aquel plan que sigan existiendo.
   */
  async planificar(bandejaId: number | null, anterior: QuitarAnterior | null, utmOrigen: string): Promise<PlanQuitar> {
    const cuentaId = await this.cuentaDelCrm();
    if (bandejaId === null) {
      const previstos = anterior?.leads ?? [];
      const siguen =
        previstos.length && this.db && cuentaId
          ? (await this.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[]) ORDER BY id`, [cuentaId, previstos])).rows.map((f) => f.id)
          : [];
      return { bandejaId: anterior?.bandejaId ?? null, conversaciones: 0, contactosBorrar: [], contactosConservados: 0, leads: siguen, leadsConservados: 0 };
    }
    const { total, contactos } = await this.conversacionesDeBandeja(bandejaId);
    const contactosBorrar: number[] = [];
    const conservados = new Set<number>();
    for (const id of contactos) {
      const solo = await this.contactoSoloEnBandeja(id, bandejaId);
      if (solo === true) contactosBorrar.push(id);
      else if (solo === false) conservados.add(id);
    }
    let leads: string[] = [];
    let leadsConservados = 0;
    if (this.db && cuentaId) {
      const candidatos = (
        await this.db.query<{ id: string; telefono_hash: string | null }>(
          `SELECT l.id, l.telefono_hash FROM leads l
            WHERE l.cuenta_id = $1 AND l.utm_origen = $2
              AND EXISTS (SELECT 1 FROM auditoria a WHERE a.accion = 'lead_creado' AND a.recurso = 'lead' AND a.recurso_id = l.id AND a.despues->>'bandejaId' = $3)
            ORDER BY l.id`,
          [cuentaId, utmOrigen, String(bandejaId)],
        )
      ).rows;
      if (candidatos.length) {
        // Sin la foto de Chatwoot no se sabe qué lead tiene actividad en otra línea: no se borra a ciegas.
        if (!this.sincronizador || this.sincronizador.estado().ultimaSincronizacion === null) throw new ErrorFotoNoLista();
        const foto = this.sincronizador.todas().map((c) => ({ bandejaId: c.bandejaId, contactoId: c.contactoId, identidadHash: c.identidadHash }));
        const r = leadsQueSeBorran(candidatos.map((c) => ({ id: c.id, telefonoHash: c.telefono_hash })), bandejaId, foto, conservados);
        leads = r.borrar;
        leadsConservados = r.conservados;
      }
    }
    return { bandejaId, conversaciones: total, contactosBorrar, contactosConservados: conservados.size, leads, leadsConservados };
  }

  /** En Chatwoot, los contactos que solo estaban en esta bandeja y, al final, la bandeja (con sus conversaciones). */
  async borrarEnChatwoot(bandejaId: number | null, plan: PlanQuitar): Promise<{ estado: EstadoPaso; contactosBorrados: number }> {
    if (bandejaId === null) return { estado: 'ya_estaba', contactosBorrados: 0 };
    let contactosBorrados = 0;
    for (const id of plan.contactosBorrar) {
      const r = await this.pedirChatwoot('DELETE', `/contacts/${id}`);
      if (r.estado >= 200 && r.estado < 300) contactosBorrados += 1;
      else if (r.estado !== 404) throw this.falloChatwoot('borrar un contacto', r.estado);
    }
    const r = await this.pedirChatwoot('DELETE', `/inboxes/${bandejaId}`);
    if (r.estado === 404) return { estado: 'ya_estaba', contactosBorrados };
    if (r.estado < 200 || r.estado >= 300) throw this.falloChatwoot('borrar la bandeja', r.estado);
    return { estado: 'hecho', contactosBorrados };
  }

  /** En el CRM, cada lead del plan con el mismo borrado que `lead:eliminar` y su fila `lead_eliminado` (con `despues`). */
  async borrarEnCrm(plan: PlanQuitar, despues: Record<string, unknown>): Promise<{ estado: EstadoPaso; leadsBorrados: number }> {
    if (!plan.leads.length) return { estado: 'ya_estaba', leadsBorrados: 0 };
    const cuentaId = await this.cuentaDelCrm();
    if (!this.db || !this.auditor || !cuentaId) throw new Error('el CRM no tiene base de datos, auditor o cuenta activa');
    const db = this.db;
    let leadsBorrados = 0;
    for (const id of plan.leads) {
      const borrado = await db.transaccion((cliente) => borrarLeadEnTransaccion(cliente, cuentaId, id));
      if (!borrado) continue;
      leadsBorrados += 1;
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'lead_eliminado',
        recurso: 'lead',
        recursoId: id,
        solicitudId: randomUUID(),
        despues,
      });
    }
    return { estado: leadsBorrados ? 'hecho' : 'ya_estaba', leadsBorrados };
  }
}
