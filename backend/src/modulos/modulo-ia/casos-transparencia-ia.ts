import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  LIMITES_IA,
  RUTAS_AGENTE_IA,
  type RespuestaProbar,
  type RespuestaTrazas,
  type RespuestaTrazasPanelIa,
  type RespuestaVistaPrevia,
  type TrazaTurno,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion, ErrorValidacion } from '../../nucleo/errores-http';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { personaPorHash } from '../chatwoot-app/persona-de-conversacion';
import { identidadDe } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { ambitoDe, idsVisibles } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import { ErrorAgenteNoDisponible, urlDelAgente } from '../prompt-agente/cliente-agente-prompt';
import { trazaSinConsumo } from '../../nucleo/sin-consumo';
import { estadoDe } from './casos-ia';

/** La persona del CRM de una conversación. */
export interface PersonaTraza {
  tipo: 'lead' | 'cliente';
  id: string;
}

/** Tiempo máximo de una llamada al agente: la vista previa y la prueba llaman al modelo. */
export const TIEMPO_MAXIMO_AGENTE_IA_MS = 45_000;
const BYTES_MAXIMOS = 2 * 1024 * 1024;
/** «Probar»: 30 mensajes por persona cada 10 minutos (cada uno llama al modelo de verdad). */
export const PRUEBAS_POR_VENTANA = 30;
const VENTANA_PRUEBAS_MS = 10 * 60 * 1000;
const ID_CHATWOOT = /^\d{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class DemasiadasPruebas extends ErrorAplicacion {
  readonly codigo = 'demasiadas_peticiones' as const;
  readonly estadoHttp = 429;
}

class NoEncontradoEnAgente extends ErrorAplicacion {
  readonly codigo = 'no_encontrado' as const;
  readonly estadoHttp = 404;
}

/**
 * El cliente de los endpoints `/interno/ia/*` del agente, con el token de servicio que el CRM ya tiene
 * (`AGENTE_TOKEN_SERVICIO`) y la misma URL interna que el prompt visible (`AGENTE_IA_URL`). No sigue redirecciones
 * y nunca escribe el token en un error.
 */
@Injectable()
export class ClienteAgenteIa {
  entorno: Record<string, string | undefined> = process.env;

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async pedir(metodo: 'GET' | 'POST' | 'DELETE', ruta: string, cuerpo?: unknown): Promise<unknown> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) throw new ErrorAgenteNoDisponible('La IA no está conectada al CRM.');
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) throw new ErrorAgenteNoDisponible(destino.error);
    let respuesta: Response;
    try {
      respuesta = await fetch(`${destino.url}${ruta}`, {
        method: metodo,
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        redirect: 'error',
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_AGENTE_IA_MS),
      });
    } catch {
      throw new ErrorAgenteNoDisponible('La IA no responde. Vuelve a intentarlo en un momento.');
    }
    if (respuesta.status === 401) throw new ErrorAgenteNoDisponible('La IA no reconoce la conexión del CRM.');
    if (respuesta.status === 404) throw new NoEncontradoEnAgente('La IA no encontró eso. Vuelve a cargar la página.');
    const texto = await respuesta.text().catch(() => '');
    if (Buffer.byteLength(texto) > BYTES_MAXIMOS) throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    let json: unknown = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    }
    if (respuesta.status === 400) {
      const mensaje = json && typeof json === 'object' && typeof (json as { mensaje?: unknown }).mensaje === 'string' ? (json as { mensaje: string }).mensaje.slice(0, 300) : 'La IA no aceptó el pedido. Revisa los datos y vuelve a intentarlo.';
      throw new ErrorValidacion(mensaje, []);
    }
    if (!respuesta.ok) throw new ErrorAgenteNoDisponible('La IA respondió con un error. Vuelve a intentarlo en un momento.');
    return json;
  }
}

/**
 * MODULO-IA : «Qué ve el agente», «Qué hizo el agente» y «Probar». El CRM no arma el prompt ni guarda trazas: se
 * los pide al agente, que lee la configuración del estado pedido por sus rutas internas (`?estado=`). Las
 * lecturas con datos de conversaciones y cada prueba quedan en la auditoría (sin textos).
 */
@Injectable()
export class CasosTransparenciaIa {
  private readonly pruebas = new Map<string, number[]>();

  constructor(
    @Inject(ClienteAgenteIa) private readonly agente: Pick<ClienteAgenteIa, 'pedir'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    // La persona de la conversación por su contacto: el hash de su identidad (teléfono o `chatwoot:<id>`), de la
    // foto del sincronizador o, si no está ahí (una resuelta), de una lectura a Chatwoot. Sin ellos (pruebas, o
    // CRM_LEER_CHATWOOT=apagado), solo se busca por la conversación.
    @Optional() @Inject(SelladorBusqueda) private readonly sellador?: Pick<SelladorBusqueda, 'hash'> | null,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'conversacion'> | null,
    @Optional() @Inject(ConsultaChatwoot) private readonly chatwoot?: Pick<ConsultaChatwoot, 'conversacion'> | null,
  ) {}

  async vistaPrevia(contexto: Contexto, cuerpo: unknown): Promise<RespuestaVistaPrevia> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const estado = estadoDe(o.estado ?? 'publicada');
    const ejemplo = o.ejemplo === undefined || o.ejemplo === null ? null : { mensaje: mensajeDe(objeto(o.ejemplo).mensaje, 'ejemplo.mensaje') };
    const conversacion = o.chatwootConversacionId === undefined || o.chatwootConversacionId === null ? null : idConversacion(o.chatwootConversacionId);
    const respuesta = (await this.agente.pedir('POST', RUTAS_AGENTE_IA.vistaPrevia, {
      estado,
      ejemplo,
      conversacion: conversacion ? { chatwootConversacionId: conversacion } : null,
    })) as RespuestaVistaPrevia;
    if (conversacion) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'ia_vista_previa_real',
        recurso: 'ia',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        despues: { seccion: 'transparencia', campos: { chatwootConversacionId: conversacion, estado } },
      });
    }
    return respuesta;
  }

  async trazas(contexto: Contexto, consulta: Record<string, unknown>): Promise<RespuestaTrazasPanelIa> {
    const cuentaId = exigirCuenta(contexto);
    const conversacion = idConversacion(consulta.chatwootConversacionId);
    const limite = consulta.limite === undefined || consulta.limite === '' ? 50 : Number(consulta.limite);
    if (!Number.isInteger(limite) || limite < 1 || limite > 200) throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: 'Entre 1 y 200.' }]);
    const parametros = new URLSearchParams({ conversacion, limite: String(limite) });
    if (typeof consulta.antesDe === 'string' && /^[A-Za-z0-9-]{1,60}$/.test(consulta.antesDe)) parametros.set('antesDe', consulta.antesDe);
    const crudo = (await this.agente.pedir('GET', `${RUTAS_AGENTE_IA.trazas}?${parametros.toString()}`)) as RespuestaTrazas;
    // la traza llega al panel sin los tokens del modelo.
    const respuesta: RespuestaTrazas = Array.isArray(crudo?.turnos) ? { ...crudo, turnos: crudo.turnos.map(trazaSinConsumo) } : crudo;
    const persona = await this.personaVisible(cuentaId, contexto, conversacion);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_trazas_consultadas',
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: {
        seccion: 'transparencia',
        campos: {
          chatwootConversacionId: conversacion,
          turnos: Array.isArray(respuesta?.turnos) ? respuesta.turnos.length : 0,
          ...(persona ? { personaTipo: persona.tipo, personaId: persona.id } : {}),
        },
      },
    });
    return { ...respuesta, personaTipo: persona?.tipo ?? null, personaId: persona?.id ?? null };
  }

  /**
   * La persona de la conversación, solo para quien puede verla: `lead:leer` para un lead y `cliente:leer` para una
   * cliente, con su ámbito. Sin ninguno de los dos, ni se busca.
   */
  private async personaVisible(cuentaId: string, contexto: Contexto, conversacion: string): Promise<PersonaTraza | null> {
    const [leads, clientes] = await Promise.all([ambitoDe(this.db, contexto, ['lead:leer']), ambitoDe(this.db, contexto, ['cliente:leer'])]);
    if (!leads && !clientes) return null;
    const persona = await this.personaDeConversacion(cuentaId, conversacion);
    if (!persona) return null;
    // Con el módulo y el ámbito de esa persona (`ambito-propios.ts`).
    const ambito = persona.tipo === 'lead' ? leads : clientes;
    if (!ambito) return null;
    const visibles = await idsVisibles(this.db, cuentaId, contexto.actor.id, persona.tipo, [persona.id], ambito);
    return visibles.has(persona.id) ? persona : null;
  }

  /**
   * MODULO-IA : de quién es la conversación, buscado en el CRM.
   *
   * 1. Por la conversación: lo último que el CRM ligó a ella (un campo de la ficha que escribió el agente, una reserva
   *    de la agenda de la IA o una solicitud de datos). Es la persona con la que el agente habló en esa conversación.
   * 2. Por el contacto: el hash de su identidad (`identidadDe`, la misma regla que el alta del agente) y
   *    `personaPorHash` (cliente por teléfono; si no, el lead, o su cliente si ya se convirtió).
   *
   * Nunca hace fallar la consulta de trazas: si Chatwoot no responde, la persona queda en `null`.
   */
  async personaDeConversacion(cuentaId: string, conversacion: string): Promise<PersonaTraza | null> {
    const ligada = await this.db.query<{ tipo: string; id: string }>(
      `SELECT tipo, id FROM (
         SELECT persona_tipo AS tipo, persona_id::text AS id, actualizado_en AS en
           FROM ficha_ia_campos WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND persona_tipo IN ('lead', 'cliente')
         UNION ALL
         SELECT CASE WHEN cliente_id IS NOT NULL THEN 'cliente' ELSE 'lead' END, COALESCE(cliente_id, lead_id)::text, creado_en
           FROM agenda_ia_reservas
          WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND (cliente_id IS NOT NULL OR lead_id IS NOT NULL)
         UNION ALL
         SELECT persona_tipo, persona_id::text, recibida_en
           FROM solicitudes_datos WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND persona_id IS NOT NULL
       ) ligadas
       ORDER BY en DESC
       LIMIT 1`,
      [cuentaId, conversacion],
    );
    const fila = ligada.rows[0];
    if (fila && (fila.tipo === 'lead' || fila.tipo === 'cliente')) return { tipo: fila.tipo, id: fila.id };
    const hash = await this.hashDelContacto(Number(conversacion));
    if (!hash) return null;
    const persona = await personaPorHash(this.db, cuentaId, hash);
    return persona ? { tipo: persona.tipo, id: persona.id } : null;
  }

  private async hashDelContacto(conversacion: number): Promise<string | null> {
    if (!this.sellador || !Number.isSafeInteger(conversacion) || conversacion <= 0) return null;
    const enFoto = this.sincronizador?.conversacion(conversacion);
    if (enFoto?.identidadHash) return enFoto.identidadHash;
    if (!this.chatwoot) return null;
    try {
      const identidad = identidadDe(await this.chatwoot.conversacion(conversacion));
      return identidad ? this.sellador.hash(identidad) : null;
    } catch {
      return null;
    }
  }

  async traza(contexto: Contexto, turnoId: string): Promise<TrazaTurno> {
    const cuentaId = exigirCuenta(contexto);
    if (!/^[A-Za-z0-9-]{1,60}$/.test(turnoId)) throw new ErrorValidacion('Turno inválido.', [{ campo: 'turnoId', mensaje: 'Identificador del turno.' }]);
    const respuesta = trazaSinConsumo((await this.agente.pedir('GET', `${RUTAS_AGENTE_IA.trazas}/${encodeURIComponent(turnoId)}`)) as TrazaTurno);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_trazas_consultadas',
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { seccion: 'transparencia', campos: { turnoId } },
    });
    return respuesta;
  }

  async probar(contexto: Contexto, cuerpo: unknown): Promise<RespuestaProbar> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const estado = estadoDe(o.estado ?? 'borrador');
    const mensaje = mensajeDe(o.mensaje, 'mensaje');
    const sesionId = o.sesionId === undefined || o.sesionId === null ? randomUUID() : typeof o.sesionId === 'string' && UUID.test(o.sesionId) ? o.sesionId : null;
    if (!sesionId) throw new ErrorValidacion('Sesión de prueba inválida.', [{ campo: 'sesionId', mensaje: 'Un uuid, o vacío para empezar una nueva.' }]);
    this.contarPrueba(contexto.actor.id);
    const crudo = (await this.agente.pedir('POST', RUTAS_AGENTE_IA.probar, { sesionId, estado, mensaje, reiniciar: o.reiniciar === true })) as RespuestaProbar;
    const respuesta: RespuestaProbar = crudo && typeof crudo === 'object' ? { ...crudo, traza: trazaSinConsumo(crudo.traza) } : crudo;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_prueba',
      recurso: 'ia',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { seccion: 'probar', campos: { sesionId, estado } },
    });
    return respuesta;
  }

  async cerrarPrueba(contexto: Contexto, sesionId: string): Promise<{ cerrada: true }> {
    exigirCuenta(contexto);
    if (!UUID.test(sesionId)) throw new ErrorValidacion('Sesión de prueba inválida.', [{ campo: 'sesionId', mensaje: 'Un uuid.' }]);
    try {
      await this.agente.pedir('DELETE', `${RUTAS_AGENTE_IA.probar}/${sesionId}`);
    } catch (error) {
      // Una sesión que el agente ya olvidó (caducó a las 2 h) está igual de cerrada.
      if (!(error instanceof NoEncontradoEnAgente)) throw error;
    }
    return { cerrada: true };
  }

  private contarPrueba(actorId: string): void {
    const ahora = Date.now();
    const recientes = (this.pruebas.get(actorId) ?? []).filter(t => ahora - t < VENTANA_PRUEBAS_MS);
    if (recientes.length >= PRUEBAS_POR_VENTANA) {
      throw new DemasiadasPruebas(`Llegaste a ${PRUEBAS_POR_VENTANA} mensajes de prueba en 10 minutos. Espera un momento y vuelve a intentarlo.`);
    }
    recientes.push(ahora);
    this.pruebas.set(actorId, recientes);
  }
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  return cuerpo as Record<string, unknown>;
}

function mensajeDe(valor: unknown, campo: string): string {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  const { min, max } = LIMITES_IA.mensajePrueba;
  if (texto.length < min || texto.length > max) throw new ErrorValidacion('Revisa el mensaje.', [{ campo, mensaje: `Entre ${min} y ${max} caracteres.` }]);
  return texto;
}

function idConversacion(valor: unknown): string {
  const texto = typeof valor === 'number' ? String(valor) : typeof valor === 'string' ? valor.trim() : '';
  if (!ID_CHATWOOT.test(texto)) throw new ErrorValidacion('Conversación inválida.', [{ campo: 'chatwootConversacionId', mensaje: 'El número de la conversación en Chatwoot.' }]);
  return texto;
}
