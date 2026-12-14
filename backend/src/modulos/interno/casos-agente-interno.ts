import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  ContextoAgente,
  PeticionConsentimiento,
  PeticionPrimeraRespuesta,
  PeticionContextoAgente,
  RespuestaReferente,
  TonoAgente,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { leerOperacionAgente, type OperacionAgente } from '../agente/casos-agente';
import type { MarcaIa } from '../../comun/contratos';
import { huellaOperacionAgente } from '../modulo-ia/casos-ia-agente';
import { leerDocumento } from '../modulo-ia/repositorio-ia';
import { identidadDeContacto, normalizarTelefono } from '../crm/telefono-normalizado';
import { esRedSocial, NOMBRE_RED, type PeticionUnirCelular, type RedSocial, type RespuestaUnirCelular } from '../../comun/contratos';
import { EntradaPipelineEstandar, type ResultadoEntrada } from '../pipeline-asesoras/pipeline-estandar';
import { detenerRelojSla } from '../scoring/reloj-sla';

/** Canal por el que entra el agente hoy. Es la clave de `canales_pausados`. */
const CANAL = 'whatsapp';

/** Quién pidió identificar: el agente (`contexto`) o el alta desde Chatwoot del CRM (decisión 3). */
type OrigenAlta = 'agente' | 'crm_chatwoot';

/**
 * con qué origen nace el lead del alta desde Chatwoot. Sin él, `whatsapp` (las bandejas 4 y 6,
 * como siempre); en una línea por QR, `whatsapp_qr` (migración 090) y la bandeja en la auditoría (el número, nunca su
 * nombre: lo escribe una persona).
 */
export interface OrigenLeadChatwoot {
  /**
   * `whatsapp` en una línea oficial adicional (Cloud API), con su bandeja en la auditoría.: `instagram` o
   * `facebook` en una bandeja de mensajes directos de esa red (el lead nace con ese canal y ese origen).
   */
  utmOrigen: 'whatsapp_qr' | 'whatsapp' | RedSocial;
  bandejaId: number;
}

/**
 * Lo que `contexto` devuelve además de `ContextoAgente`. `operacion` es el MISMO bloque que ve el panel en
 * `GET /api/agente-ia`, sin nada añadido; `actualizadoEn` va a su lado, en la raíz de la respuesta (la última
 * vez que se guardó la configuración del agente), para que el agente sepa si cambió. Cada campo sin valor va como
 * `null`, nunca se omite: `null` = «usa el valor del servidor». Sin claves ni datos de clientes.
 */
export interface OperacionParaAgente {
  operacion: OperacionAgente;
  actualizadoEn: string | null;
  /**
   * MODULO-IA : la versión publicada de la configuración del módulo «Inteligencia artificial» y cuándo se publicó.
   * Si cambió, el agente relee `GET /api/interno/agente/ia` antes de responder. `version` 0 = nunca publicada.
   */
  ia: MarcaIa;
}

/** La persona que resulta de identificar (o abrir) a quien escribe. */
export interface PersonaIdentificada {
  tipo: 'cliente' | 'lead';
  id: string;
  nueva: boolean;
}

/**
 * Lo que el servicio agente-ia le pide al CRM (ADR-018).
 *
 * El agente ya no toca la base `negocio`: pregunta aquí quién escribe, con qué
 * ajustes responder y si hay un corte activo, y avisa aquí de lo que el CRM
 * debe registrar. El CRM sigue siendo el único que escribe en sus tablas.
 *
 * La identificación es la que hacía el webhook de Chatwoot cuando vivía en el
 * CRM (casos-webhook-chatwoot.ts, retirado en esta misma fase), con sus
 * arreglos de carreras intactos: dos mensajes casi simultáneos de la misma
 * persona no abren dos leads.
 */
@Injectable()
export class CasosAgenteInterno {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly sellador: SelladorBusqueda,
    private readonly auditor: Auditor,
    // Decisión 1: el lead nuevo entra en la primera etapa del pipeline estandarizado. Opcional (las
    // pruebas que no lo dan crean el lead como antes).
    @Optional() @Inject(EntradaPipelineEstandar) private readonly entrada?: Pick<EntradaPipelineEstandar, 'colocarNuevoLead'> | null,
  ) {}

  async contexto(cuerpo: unknown): Promise<ContextoAgente & OperacionParaAgente> {
    const peticion = validarContexto(cuerpo);
    const cuentaId = await this.cuentaActiva();
    const persona = await this.identificar(cuentaId, peticion);
    const ajustes = await this.ajustes(cuentaId);
    // El catálogo de demostración (025) no es la oferta del negocio: el
    // agente habla con personas reales y no puede ofrecerles un servicio
    // ni un precio inventados.
    const servicios = await this.db.query<{ nombre: string; descripcion_publica: string; precio_referencia_cop: number }>(
      `SELECT nombre, descripcion_publica, precio_referencia_cop FROM servicios WHERE cuenta_id = $1 AND activo = true AND NOT es_demo ORDER BY nombre`,
      [cuentaId],
    );
    const referente = await this.db.query<{ nombre_visible: string }>(
      `SELECT nombre_visible FROM profesionales WHERE cuenta_id = $1 AND es_referente = true LIMIT 1`,
      [cuentaId],
    );
    // quien escribe por Instagram o Facebook sin celular (su identidad es su contacto de Chatwoot): ¿lo dio ya?
    const sinTelefono = !!peticion.canal && !normalizarTelefono(peticion.telefono ?? '');
    const conCelular = sinTelefono ? await this.tieneCelular(cuentaId, persona) : null;
    return {
      cuentaId,
      persona: { ...persona, nombre: await this.nombreDe(cuentaId, persona), ...(conCelular === null ? {} : { conCelular }) },
      recurrente: persona.tipo === 'cliente' ? await this.recurrente(cuentaId, persona.id, ajustes.umbral) : false,
      ajustes: { tono: ajustes.tono, costoAsesoriaCop: ajustes.costo, textoIdentificacion: ajustes.texto },
      servicios: servicios.rows.map(fila => ({
        nombre: fila.nombre,
        descripcionPublica: fila.descripcion_publica,
        precioReferenciaCop: fila.precio_referencia_cop,
      })),
      referente: referente.rows[0]?.nombre_visible ?? null,
      pausa: await this.pausa(cuentaId),
      ...(await this.operacion(cuentaId)),
    };
  }

  /** El bloque `operacion` de la cuenta y cuándo se guardó (ver `OperacionParaAgente`), leído igual que lo lee el panel. */
  private async operacion(cuentaId: string): Promise<OperacionParaAgente> {
    const { operacion, actualizadoEn } = await leerOperacionAgente(this.db, cuentaId);
    const publicada = await leerDocumento(this.db, cuentaId, 'publicada');
    // con la huella de lo que el agente lee de la agenda (margen, caducidad, horario, festivos): si cambia, relee `/ia`.
    const huella = await huellaOperacionAgente(this.db, cuentaId);
    const ia: MarcaIa = publicada.version > 0 ? { version: publicada.version, actualizadoEn: publicada.actualizadoEn, huella } : { version: 0, actualizadoEn: null, huella };
    return { operacion, actualizadoEn, ia };
  }

  /**
   * decisión 3 («El CRM crea la ficha»): la MISMA identificación y alta que pide el agente en
   * `contexto` (cliente primero, deduplicado por `telefono_hash`, `colocarNuevoLead` si abre el lead), para el alta
   * desde Chatwoot del CRM (`alta-desde-chatwoot.ts`), que funciona con la IA apagada. Dos diferencias, ninguna
   * en lo que se guarda: espera a la colocación (aquí no hay tope de 8 s; nunca lanza) y la auditoría `lead_creado`
   * lleva `origen: 'crm_chatwoot'`. Cuando la IA se encienda, su `contexto` encuentra este lead por el hash y no duplica.
   */
  async identificarDesdeChatwoot(
    peticion: PeticionContextoAgente,
    linea?: OrigenLeadChatwoot,
  ): Promise<{ cuentaId: string; persona: PersonaIdentificada; colocacion: ResultadoEntrada | null }> {
    const cuentaId = await this.cuentaActiva();
    const { persona, colocacion } = await this.identificarOAbrir(cuentaId, peticion, 'crm_chatwoot', linea);
    return { cuentaId, persona, colocacion: colocacion ? await colocacion : null };
  }

  /**
   * el nombre de un lead que nació sin él («Contacto de Instagram», «Comentó en Facebook»…) pasa a ser el que ahora
   * se sabe (el de su perfil o su @usuario). Un nombre que alguien escribió no se toca. Devuelve si cambió.
   */
  async nombrarSiGenerico(leadId: string, nombre: string): Promise<boolean> {
    const cuentaId = await this.cuentaActiva();
    const r = await this.db.query<{ nombre_cifrado: string }>(`SELECT nombre_cifrado FROM leads WHERE id = $1 AND cuenta_id = $2`, [leadId, cuentaId]);
    const fila = r.rows[0];
    if (!fila || !nombre.trim()) return false;
    let actual = '';
    try {
      actual = this.cifrador.descifrar(fila.nombre_cifrado);
    } catch {
      return false;
    }
    if (!/^(Contacto de|Comentó en) (Instagram|Facebook|WhatsApp)$/.test(actual.trim())) return false;
    await this.db.query(`UPDATE leads SET nombre_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [leadId, cuentaId, this.cifrador.cifrar(nombre.trim().slice(0, 120))]);
    return true;
  }

  /**
   * quien ya tiene lead escribe por otra línea con otro nombre de contacto. El
   * nombre del lead pasa a ser el de ese contacto SOLO si el que tiene salió del perfil de WhatsApp (el contacto de
   * Chatwoot con que se abrió). Se sabe de dónde salió así (no hay una columna para eso):
   *  - nadie lo escribió a mano: ninguna auditoría `lead_editado` con el campo `nombre`, y el lead no lo creó una
   *    persona del equipo (`lead_creado` con actor; el alta del agente y la del CRM no lo tienen);
   *  - los «Datos para agendar» (nombres y apellidos, que llenan la asesora o la IA con `registrar_datos`) están
   *    vacíos: si alguien ya confirmó cómo se llama, eso manda;
   *  - es un lead de WhatsApp sin convertir.
   * El nombre nuevo no puede ser un número ni estar vacío. Queda en la auditoría (`lead_nombre_desde_perfil`, con la
   * línea y la conversación; nunca los nombres). Devuelve si cambió.
   */
  async renombrarDesdePerfil(leadId: string, nombre: string, via: { bandejaId: number; chatwootConversacionId: string }): Promise<boolean> {
    const nuevo = nombre.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!esNombreDePerfil(nuevo)) return false;
    const cuentaId = await this.cuentaActiva();
    const r = await this.db.query<{
      nombre_cifrado: string;
      nombres_cifrado: string | null;
      primer_apellido_cifrado: string | null;
      segundo_apellido_cifrado: string | null;
      canal: string;
      estado: string;
      cliente_id: string | null;
      confirmado: boolean;
    }>(
      `SELECT l.nombre_cifrado, l.nombres_cifrado, l.primer_apellido_cifrado, l.segundo_apellido_cifrado, l.canal, l.estado, l.cliente_id,
              EXISTS (
                SELECT 1 FROM auditoria a
                WHERE a.cuenta_id = l.cuenta_id AND a.recurso = 'lead' AND a.recurso_id = l.id
                  AND ((a.accion = 'lead_editado' AND coalesce(a.despues->'campos', '[]'::jsonb) @> '["nombre"]'::jsonb)
                       OR (a.accion = 'lead_creado' AND a.actor_id IS NOT NULL))
              ) AS confirmado
       FROM leads l WHERE l.id = $1 AND l.cuenta_id = $2`,
      [leadId, cuentaId],
    );
    const fila = r.rows[0];
    if (!fila || fila.cliente_id || fila.estado === 'convertido' || fila.canal !== 'whatsapp' || fila.confirmado) return false;
    const lleno = (v: string | null) => {
      if (!v) return false;
      try {
        return this.cifrador.descifrar(v).trim() !== '';
      } catch {
        return true;
      }
    };
    if (lleno(fila.nombres_cifrado) || lleno(fila.primer_apellido_cifrado) || lleno(fila.segundo_apellido_cifrado)) return false;
    let actual = '';
    try {
      actual = this.cifrador.descifrar(fila.nombre_cifrado);
    } catch {
      return false;
    }
    if (actual.replace(/\s+/g, ' ').trim().toLowerCase() === nuevo.toLowerCase()) return false;
    await this.db.query(`UPDATE leads SET nombre_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [leadId, cuentaId, this.cifrador.cifrar(nuevo)]);
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'lead_nombre_desde_perfil',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: randomUUID(),
      despues: { campos: ['nombre'], origen: 'perfil_whatsapp', bandejaId: via.bandejaId, chatwootConversacionId: via.chatwootConversacionId },
    });
    return true;
  }

  /** El cliente pidió que la atienda el profesional referente. */
  async marcarReferente(clienteId: string): Promise<RespuestaReferente> {
    const cuentaId = await this.cuentaActiva();
    const resultado = await this.db.query(
      `UPDATE clientes SET profesional_preferido_id = (SELECT id FROM profesionales WHERE cuenta_id = $2 AND es_referente = true LIMIT 1)
       WHERE id = $1 AND cuenta_id = $2`,
      [clienteId, cuentaId],
    );
    return { actualizado: (resultado.rowCount ?? 0) > 0 };
  }

  /**
   * Primera respuesta humana a un lead. Solo escribe si el lead no la
   * tenía: la primera es la que cuenta para el SLA, y un clic manual previo
   * no se pisa. Idempotente: Chatwoot puede reentregar el evento. El mismo
   * «Ya le respondí» que el tablero (`detenerRelojSla`), con la hora del
   * mensaje y sin asignar asesora.
   */
  async registrarPrimeraRespuesta(leadId: string, cuerpo: unknown): Promise<{ registrada: boolean }> {
    const peticion = validarPrimeraRespuesta(cuerpo);
    const cuentaId = await this.cuentaActiva();
    const registrada = await detenerRelojSla(this.db, leadId, cuentaId, { asignarA: null, respondidoEn: peticion.respondidoEn });
    if (registrada) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'lead_primera_respuesta',
        recurso: 'lead',
        recursoId: leadId,
        solicitudId: randomUUID(),
        despues: {
          respondidoEn: peticion.respondidoEn,
          origen: 'chatwoot',
          chatwootConversacionId: peticion.chatwootConversacionId,
          chatwootMensajeId: peticion.chatwootMensajeId,
        },
      });
    }
    return { registrada };
  }

  /**
   * La autorización de tratamiento de datos cambió en una conversación.
   *
   * El estado de la conversación vive en el agente, pero la **prueba** de la
   * autorización (protección de datos) queda aquí, en la auditoría inmutable del CRM, que
   * es donde se buscará el día que alguien pregunte quién autorizó qué.
   */
  async registrarConsentimiento(cuerpo: unknown): Promise<{ registrado: true }> {
    const peticion = validarConsentimiento(cuerpo);
    const cuentaId = await this.cuentaActiva();
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: peticion.estado === 'aceptado' ? 'consentimiento_datos_aceptado' : 'consentimiento_datos_rechazado',
      recurso: peticion.persona.tipo,
      recursoId: peticion.persona.id,
      solicitudId: randomUUID(),
      despues: {
        canal: CANAL,
        chatwootConversacionId: peticion.chatwootConversacionId,
        chatwootMensajeId: peticion.chatwootMensajeId,
      },
    });
    return { registrado: true };
  }

  /**
   * A qué cuenta pertenece el mensaje. Hoy hay un solo negocio: la única cuenta
   * activa. Con más de una habrá que mapear la cuenta de Chatwoot con la del
   * CRM; se deja explícito para que ese día se vea aquí.
   */
  private async cuentaActiva(): Promise<string> {
    const ahora = Date.now();
    if (this.cuentaCache && ahora < this.cuentaCache.expira) return this.cuentaCache.id;
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const id = fila.rows[0]?.id;
    if (!id) throw new ErrorNoEncontrado('No hay una cuenta activa a la que atribuir el mensaje.');
    this.cuentaCache = { id, expira: ahora + 60_000 };
    return id;
  }

  private cuentaCache: { id: string; expira: number } | null = null;

  /** Busca por teléfono (su hash) a quien escribe; si no está, abre un lead. El camino del agente (`contexto`). */
  private async identificar(cuentaId: string, peticion: PeticionContextoAgente): Promise<PersonaIdentificada> {
    return (await this.identificarOAbrir(cuentaId, peticion, 'agente')).persona;
  }

  /**
   * La regla única de identificación y alta (la del agente y la del alta desde Chatwoot del CRM). `colocacion`: la
   * entrada del lead recién abierto en la primera etapa del pipeline estandarizado, en marcha (nunca rechaza); `null`
   * si no se abrió nada o no hay entrada.
   */
  private async identificarOAbrir(
    cuentaId: string,
    peticion: PeticionContextoAgente,
    origen: OrigenAlta,
    linea?: OrigenLeadChatwoot,
  ): Promise<{ persona: PersonaIdentificada; colocacion: Promise<ResultadoEntrada> | null }> {
    // v-07: el teléfono se normaliza a E.164 con el mismo
    // validador del alta manual ANTES del hash (`normalizarTelefono`): «300 123
    // 4567» y «+57 300 123 4567» son la misma persona y caen en el mismo lead.
    // Sin teléfono (DM de Instagram o Facebook), o con uno que no lo es, se usa
    // el id del contacto en Chatwoot, que es estable: quien vuelve a escribir
    // cae en el mismo lead.
    const identidad = identidadDeContacto(peticion.telefono, peticion.chatwootContactoId);
    if (!identidad) throw new ErrorValidacion('Hace falta el teléfono o el id del contacto en Chatwoot.', []);
    const hash = this.sellador.hash(identidad);

    const cliente = await this.db.query<{ id: string }>(`SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, hash]);
    if (cliente.rows[0]) return { persona: { tipo: 'cliente', id: cliente.rows[0].id, nueva: false }, colocacion: null };

    // el lead que ya pasó a cliente es ese cliente, aunque su cliente tenga otro celular (se unió por
    // el documento, o el lead escribió sin teléfono): la misma regla que la ficha de Chatwoot (`PersonaDeConversacion`) y
    // que las promociones por público. Así el agente sabe en cada turno si quien escribe es lead o cliente.
    const lead = await this.db.query<{ id: string; cliente_id: string | null }>(
      `SELECT id, cliente_id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, hash],
    );
    if (lead.rows[0]?.cliente_id) return { persona: { tipo: 'cliente', id: lead.rows[0].cliente_id, nueva: false }, colocacion: null };
    if (lead.rows[0]) return { persona: { tipo: 'lead', id: lead.rows[0].id, nueva: false }, colocacion: null };
    // otra identidad del mismo lead (el celular que dio por Instagram o Facebook, o su contacto de Chatwoot unido a
    // un lead que ya existía). Así quien dio su celular por Instagram y luego escribe por WhatsApp no abre otro lead.
    const otra = await this.porOtraIdentidad(cuentaId, hash);
    if (otra) return { persona: otra, colocacion: null };
    // el número que aparece después. Quien escribió sin número (línea por QR con el número oculto, o usuario
    // de WhatsApp) tiene su lead por su contacto de Chatwoot; cuando ese MISMO contacto trae su número, ese número se une
    // a ese lead (como el celular dado por Instagram o Facebook) en vez de abrir otro. Solo en el alta desde Chatwoot,
    // que verificó ese número con su WhatsApp (un teléfono escrito a mano en el contacto no se une).
    const delContacto = origen === 'crm_chatwoot' ? await this.unirNumeroAlContacto(cuentaId, identidad, peticion) : null;
    if (delContacto) return { persona: delContacto, colocacion: null };

    // la red del mensaje directo la dice el agente (`canal`) o, en el alta desde Chatwoot, la bandeja (`linea`).
    const red: RedSocial | null = linea && esRedSocial(linea.utmOrigen) ? linea.utmOrigen : esRedSocial(peticion.canal) ? peticion.canal : null;
    const nombre = (peticion.nombre ?? '').trim() || `Contacto de ${red ? NOMBRE_RED[red] : 'WhatsApp'}`;
    const utmOrigen = red ?? linea?.utmOrigen ?? 'whatsapp';
    const canal = red ?? 'whatsapp';
    // `RETURNING id` con `ON CONFLICT DO NOTHING`: si otro mensaje de la misma
    // persona creó el lead primero, no se devuelve un id que no existe.
    const insertado = await this.db.query<{ id: string }>(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
       VALUES ($1,$2,$3,$4,$5,$7,'nuevo',$6)
       ON CONFLICT (cuenta_id, telefono_hash) DO NOTHING
       RETURNING id`,
      [randomUUID(), cuentaId, this.cifrador.cifrar(nombre), this.cifrador.cifrar(identidad), hash, utmOrigen, canal],
    );
    const creado = insertado.rows[0]?.id;
    if (creado) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'lead_creado',
        recurso: 'lead',
        recursoId: creado,
        solicitudId: randomUUID(),
        // decisión 3: el alta desde Chatwoot del CRM lo dice; la del agente queda como estaba.
        despues: {
          estado: 'nuevo',
          utmOrigen,
          chatwootConversacionId: peticion.chatwootConversacionId,
          ...(origen === 'crm_chatwoot' ? { origen } : {}),
          ...(linea ? { bandejaId: linea.bandejaId } : {}),
        },
      });
      // El agente no la espera: pide el contexto con un tope de 8 s y esto puede leer Chatwoot. Nunca lanza (el `.catch`
      // es por si acaso): si no se puede, el motor lo coloca en su vuelta (si la conversación es de una bandeja del CRM).
      const colocacion = this.entrada
        ? this.entrada.colocarNuevoLead(cuentaId, creado, peticion.chatwootConversacionId).catch((): ResultadoEntrada => 'fallo')
        : null;
      return { persona: { tipo: 'lead', id: creado, nueva: true }, colocacion };
    }
    const ya = await this.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, hash]);
    const id = ya.rows[0]?.id;
    if (!id) throw new Error('conflicto al abrir el lead pero no se encuentra');
    return { persona: { tipo: 'lead', id, nueva: false }, colocacion: null };
  }

  /**
   * `identidad` es un número que no es de nadie y el contacto de Chatwoot que lo trae ya tenía lead por
   * `chatwoot:<id>` (escribió sin número). El número queda como otra identidad de ese lead (`leads_identidades`,
   * `celular`) y como su celular de contacto si no tenía, con la auditoría `lead_celular_unido` (nunca el número).
   * Devuelve esa persona, o `null` si no aplica (sin contacto, la identidad no es un número o el contacto no tenía lead).
   */
  private async unirNumeroAlContacto(cuentaId: string, identidad: string, peticion: PeticionContextoAgente): Promise<PersonaIdentificada | null> {
    const contactoId = String(peticion.chatwootContactoId ?? '').trim();
    if (!contactoId || identidad.startsWith('chatwoot:') || !normalizarTelefono(identidad)) return null;
    const selloContacto = this.sellador.hash(`chatwoot:${contactoId}`);
    const propio = await this.db.query<{ id: string; cliente_id: string | null; celular_contacto_cifrado: string | null }>(
      `SELECT id, cliente_id, celular_contacto_cifrado FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, selloContacto],
    );
    const lead = propio.rows[0];
    if (!lead) return this.porOtraIdentidad(cuentaId, selloContacto);
    const insertado = await this.db.query(
      `INSERT INTO leads_identidades (cuenta_id, identidad_hash, lead_id, origen) VALUES ($1, $2, $3, 'celular') ON CONFLICT DO NOTHING`,
      [cuentaId, this.sellador.hash(identidad), lead.id],
    );
    if (!lead.celular_contacto_cifrado) {
      await this.db.query(`UPDATE leads SET celular_contacto_cifrado = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [
        lead.id,
        cuentaId,
        this.cifrador.cifrar(identidad),
      ]);
    }
    if ((insertado.rowCount ?? 0) > 0) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'lead_celular_unido',
        recurso: 'lead',
        recursoId: lead.id,
        solicitudId: randomUUID(),
        despues: { red: 'whatsapp', resultado: 'unido', chatwootConversacionId: peticion.chatwootConversacionId },
      });
    }
    return lead.cliente_id ? { tipo: 'cliente', id: lead.cliente_id, nueva: false } : { tipo: 'lead', id: lead.id, nueva: false };
  }

  /** la persona de una identidad que no es el `telefono_hash` de nadie, por `leads_identidades`; o `null`. */
  private async porOtraIdentidad(cuentaId: string, hash: string): Promise<PersonaIdentificada | null> {
    const r = await this.db.query<{ id: string; cliente_id: string | null }>(
      `SELECT l.id, l.cliente_id FROM leads_identidades i JOIN leads l ON l.id = i.lead_id AND l.cuenta_id = i.cuenta_id
        WHERE i.cuenta_id = $1 AND i.identidad_hash = $2 LIMIT 1`,
      [cuentaId, hash],
    );
    const f = r.rows[0];
    if (!f) return null;
    return f.cliente_id ? { tipo: 'cliente', id: f.cliente_id, nueva: false } : { tipo: 'lead', id: f.id, nueva: false };
  }

  /**
   * ¿tiene el CRM un celular de esta persona? Un cliente, sí (su ficha lo trae). Un lead, si tiene el celular de
   * contacto (061) o un celular unido en `leads_identidades`.
   */
  private async tieneCelular(cuentaId: string, persona: PersonaIdentificada): Promise<boolean> {
    if (persona.tipo === 'cliente') return true;
    const r = await this.db.query<{ si: boolean; telefono_cifrado: string }>(
      `SELECT (l.celular_contacto_cifrado IS NOT NULL
               OR EXISTS (SELECT 1 FROM leads_identidades i WHERE i.cuenta_id = l.cuenta_id AND i.lead_id = l.id AND i.origen = 'celular')) AS si,
              l.telefono_cifrado
         FROM leads l WHERE l.id = $1 AND l.cuenta_id = $2`,
      [persona.id, cuentaId],
    );
    const f = r.rows[0];
    if (!f) return false;
    if (f.si) return true;
    // El lead nació por WhatsApp (su identidad es un celular) y su contacto de Instagram o Facebook se unió a él.
    try {
      return normalizarTelefono(this.cifrador.descifrar(f.telefono_cifrado)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * (`POST /api/interno/agente/celular`): quien escribe por Instagram o Facebook dio su celular. Se une a la MISMA
   * persona que ya tenía su contacto de Chatwoot, sin abrir otra:
   *  · si ese celular no es de nadie: queda como celular de contacto del lead (061, para verlo en la ficha) y como otra
   *    identidad del lead (`leads_identidades`, `celular`): el día que escriba por WhatsApp cae en el mismo lead;
   *  · si ese celular ya era de un cliente o de otro lead (escribió antes por WhatsApp): su contacto de Chatwoot pasa a
   *    apuntar a esa persona (`leads_identidades`, `chatwoot`) y el lead de Instagram o Facebook deja de identificarlo
   *    (su `telefono_hash` pasa a `unido:<id>`, queda «perdido» con una nota y su historia intacta): desde el mensaje
   *    siguiente el agente y el CRM la ven como una sola. Si es un cliente sin lead, el lead de la red pasa a ser de
   *    ella (`cliente_id`, como «Pasar a cliente»).
   * Nunca abre un lead por esto. Idempotente. La auditoría lleva qué pasó, nunca el número.
   */
  async unirCelular(cuerpo: unknown): Promise<RespuestaUnirCelular> {
    const p = validarUnirCelular(cuerpo);
    const cuentaId = await this.cuentaActiva();
    const celular = normalizarTelefono(p.celular);
    if (!celular || !/^\+573\d{9}$/.test(celular)) return { resultado: 'invalido', persona: null };
    const selloContacto = this.sellador.hash(`chatwoot:${p.chatwootContactoId}`);
    const selloCelular = this.sellador.hash(celular);
    const actual = await this.db.query<{ id: string; cliente_id: string | null; celular_contacto_cifrado: string | null }>(
      `SELECT id, cliente_id, celular_contacto_cifrado FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, selloContacto],
    );
    const propio = actual.rows[0] ?? null;
    // La persona que ya tiene ese celular (cliente primero, como `identificarOAbrir`).
    const cliente = await this.db.query<{ id: string }>(`SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, selloCelular]);
    const leadCelular = await this.db.query<{ id: string; cliente_id: string | null }>(
      `SELECT id, cliente_id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, selloCelular],
    );
    const pac = cliente.rows[0];
    const lc = leadCelular.rows[0];
    const duena: PersonaIdentificada | null = pac
      ? { tipo: 'cliente', id: pac.id, nueva: false }
      : lc
        ? lc.cliente_id
          ? { tipo: 'cliente', id: lc.cliente_id, nueva: false }
          : { tipo: 'lead', id: lc.id, nueva: false }
        : await this.porOtraIdentidad(cuentaId, selloCelular);

    if (!propio) {
      // El contacto ya estaba unido a alguien (por un celular de antes) o aún no tiene lead: no se abre nada.
      const unido = await this.porOtraIdentidad(cuentaId, selloContacto);
      if (unido) return { resultado: 'ya_estaba', persona: { tipo: unido.tipo, id: unido.id } };
      return { resultado: 'sin_persona', persona: null };
    }
    const delPropio: PersonaIdentificada = propio.cliente_id ? { tipo: 'cliente', id: propio.cliente_id, nueva: false } : { tipo: 'lead', id: propio.id, nueva: false };
    const solicitudId = randomUUID();

    // Ese celular no es de nadie, o ya es de esta misma persona: se queda en este lead.
    if (!duena || (duena.tipo === 'lead' && duena.id === propio.id) || (duena.tipo === 'cliente' && duena.id === propio.cliente_id)) {
      const insertado = await this.db.query(
        `INSERT INTO leads_identidades (cuenta_id, identidad_hash, lead_id, origen) VALUES ($1, $2, $3, 'celular') ON CONFLICT DO NOTHING`,
        [cuentaId, selloCelular, propio.id],
      );
      if (!propio.celular_contacto_cifrado) {
        await this.db.query(`UPDATE leads SET celular_contacto_cifrado = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [
          propio.id,
          cuentaId,
          this.cifrador.cifrar(celular),
        ]);
      }
      const nuevo = (insertado.rowCount ?? 0) > 0;
      if (nuevo) {
        await this.auditor.registrar({
          cuentaId,
          actorId: null,
          accion: 'lead_celular_unido',
          recurso: 'lead',
          recursoId: propio.id,
          solicitudId,
          despues: { red: p.red, resultado: 'unido', chatwootConversacionId: p.chatwootConversacionId },
        });
      }
      return { resultado: nuevo ? 'unido' : 'ya_estaba', persona: { tipo: delPropio.tipo, id: delPropio.id } };
    }

    // Ese celular es de otra persona: el contacto de Chatwoot pasa a ser de ella y el lead de la red deja de identificarlo.
    const destinoLead =
      duena.tipo === 'lead'
        ? duena.id
        : ((await this.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND cliente_id = $2 AND id <> $3 ORDER BY creado_en LIMIT 1`, [cuentaId, duena.id, propio.id])).rows[0]?.id ?? null);
    if (destinoLead) {
      await this.db.query(
        `INSERT INTO leads_identidades (cuenta_id, identidad_hash, lead_id, origen) VALUES ($1, $2, $3, 'chatwoot')
         ON CONFLICT (cuenta_id, identidad_hash) DO UPDATE SET lead_id = EXCLUDED.lead_id, origen = EXCLUDED.origen`,
        [cuentaId, selloContacto, destinoLead],
      );
      await this.db.query(
        `UPDATE leads SET telefono_hash = $3, estado = 'perdido',
                notas = CASE WHEN coalesce(notas, '') = '' THEN $4 ELSE notas || chr(10) || $4 END, actualizado_en = now()
          WHERE id = $1 AND cuenta_id = $2`,
        [propio.id, cuentaId, this.sellador.hash(`unido:${propio.id}`), 'Unido a otro lead por el celular que dio por Instagram o Facebook.'],
      );
    } else {
      // Un cliente sin lead: el lead de la red pasa a ser de ella (como «Pasar a cliente»), sin borrar nada.
      await this.db.query(`UPDATE leads SET cliente_id = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2 AND cliente_id IS NULL`, [
        propio.id,
        cuentaId,
        duena.id,
      ]);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'lead_celular_unido',
      recurso: 'lead',
      recursoId: propio.id,
      solicitudId,
      despues: { red: p.red, resultado: 'con_otro', unidoA: { tipo: duena.tipo, id: duena.id }, chatwootConversacionId: p.chatwootConversacionId },
    });
    return { resultado: 'con_otro', persona: { tipo: duena.tipo, id: duena.id } };
  }

  private async nombreDe(cuentaId: string, persona: { tipo: 'cliente' | 'lead'; id: string }): Promise<string | null> {
    if (persona.tipo === 'cliente') {
      const fila = await this.db.query<{ nombres_cifrado: string }>(`SELECT nombres_cifrado FROM clientes WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
      return fila.rows[0] ? this.cifrador.descifrar(fila.rows[0].nombres_cifrado) : null;
    }
    const fila = await this.db.query<{ nombre_cifrado: string }>(`SELECT nombre_cifrado FROM leads WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
    return fila.rows[0] ? this.cifrador.descifrar(fila.rows[0].nombre_cifrado) : null;
  }

  private async ajustes(cuentaId: string): Promise<{ tono: TonoAgente; costo: number; texto: string; umbral: number }> {
    const consulta = await this.db.query<{ tono: TonoAgente; costo_asesoria_cop: number; texto_identificacion: string; umbral_recurrente_meses: number }>(
      `SELECT tono, costo_asesoria_cop, texto_identificacion, umbral_recurrente_meses FROM ajustes_cuenta WHERE cuenta_id = $1`,
      [cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('La cuenta no tiene ajustes.');
    return { tono: fila.tono, costo: fila.costo_asesoria_cop, texto: fila.texto_identificacion, umbral: fila.umbral_recurrente_meses };
  }

  private async recurrente(cuentaId: string, clienteId: string, meses: number): Promise<boolean> {
    const consulta = await this.db.query(
      `SELECT id FROM citas WHERE cuenta_id = $1 AND cliente_id = $2 AND estado = 'asistio' AND inicio > now() - make_interval(months => $3) LIMIT 1`,
      [cuentaId, clienteId, meses],
    );
    return (consulta.rowCount ?? 0) > 0;
  }

  /**
   * Las tres banderas del corte. La de canal (`canales_pausados`) existía desde
   * la migración 011 pero el agente no la leía: un corte por canal no detenía
   * nada. Ahora sí.
   */
  private async pausa(cuentaId: string): Promise<ContextoAgente['pausa']> {
    const consulta = await this.db.query<{ global: boolean | null; cuenta: boolean | null; canal: boolean }>(
      `SELECT
         (SELECT bot_pausado_global FROM ajustes_plataforma WHERE id = 1) AS global,
         (SELECT bot_pausado FROM ajustes_cuenta WHERE cuenta_id = $1) AS cuenta,
         EXISTS (SELECT 1 FROM canales_pausados WHERE cuenta_id = $1 AND canal = $2) AS canal`,
      [cuentaId, CANAL],
    );
    const fila = consulta.rows[0];
    return { global: fila?.global === true, cuenta: fila?.cuenta === true, canal: fila?.canal === true };
  }
}

/**
 * ¿Sirve como nombre de una persona el nombre de un contacto de WhatsApp? No si está vacío, si es un número (Evolution y
 * Chatwoot ponen el teléfono cuando el perfil no tiene nombre) o si es el de relleno de Chatwoot. Pura.
 */
export function esNombreDePerfil(nombre: string): boolean {
  const limpio = nombre.trim();
  if (!/\p{L}.*\p{L}/u.test(limpio)) return false;
  if (/^[+\d\s().-]+$/.test(limpio)) return false;
  return !/^(john doe|contacto de (whatsapp|instagram|facebook))$/i.test(limpio);
}

function texto(valor: unknown, maximo: number): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'string' && typeof valor !== 'number') throw new ErrorValidacion('Campo con tipo inválido.', []);
  const limpio = String(valor).trim();
  if (limpio.length > maximo) throw new ErrorValidacion('Campo demasiado largo.', []);
  return limpio || null;
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('Cuerpo inválido.', []);
  return cuerpo as Record<string, unknown>;
}

export function validarContexto(cuerpo: unknown): PeticionContextoAgente {
  const o = objeto(cuerpo);
  const chatwootConversacionId = texto(o.chatwootConversacionId, 40);
  if (!chatwootConversacionId) throw new ErrorValidacion('Falta chatwootConversacionId.', []);
  return {
    telefono: texto(o.telefono, 40),
    chatwootContactoId: texto(o.chatwootContactoId, 40),
    nombre: texto(o.nombre, 160),
    chatwootConversacionId,
    // solo `instagram` o `facebook`; cualquier otro valor se ignora (como si no viniera).
    ...(esRedSocial(o.canal) ? { canal: o.canal } : {}),
  };
}

/** el cuerpo de `POST /api/interno/agente/celular`. */
export function validarUnirCelular(cuerpo: unknown): PeticionUnirCelular {
  const o = objeto(cuerpo);
  const chatwootContactoId = texto(o.chatwootContactoId, 40);
  const chatwootConversacionId = texto(o.chatwootConversacionId, 40);
  const celular = texto(o.celular, 40);
  if (!chatwootContactoId || !/^\d+$/.test(chatwootContactoId)) throw new ErrorValidacion('Falta el id del contacto en Chatwoot.', []);
  if (!chatwootConversacionId) throw new ErrorValidacion('Falta chatwootConversacionId.', []);
  if (!celular) throw new ErrorValidacion('Falta el celular.', []);
  if (!esRedSocial(o.red)) throw new ErrorValidacion('La red debe ser instagram o facebook.', []);
  return { chatwootContactoId, chatwootConversacionId, celular, red: o.red };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validarConsentimiento(cuerpo: unknown): PeticionConsentimiento {
  const o = objeto(cuerpo);
  const persona = objeto(o.persona);
  const tipo = persona.tipo;
  const id = texto(persona.id, 40);
  if ((tipo !== 'cliente' && tipo !== 'lead') || !id || !UUID.test(id)) throw new ErrorValidacion('Persona inválida.', []);
  if (o.estado !== 'aceptado' && o.estado !== 'rechazado') throw new ErrorValidacion('Estado de consentimiento inválido.', []);
  const chatwootConversacionId = texto(o.chatwootConversacionId, 40);
  const chatwootMensajeId = texto(o.chatwootMensajeId, 40);
  if (!chatwootConversacionId || !chatwootMensajeId) throw new ErrorValidacion('Faltan los datos de la conversación de Chatwoot.', []);
  return { persona: { tipo, id }, estado: o.estado, chatwootConversacionId, chatwootMensajeId };
}

export function validarPrimeraRespuesta(cuerpo: unknown, ahora: Date = new Date()): PeticionPrimeraRespuesta {
  const o = objeto(cuerpo);
  const respondidoEn = texto(o.respondidoEn, 40);
  const instante = respondidoEn ? new Date(respondidoEn) : null;
  if (!instante || Number.isNaN(instante.getTime())) throw new ErrorValidacion('respondidoEn debe ser una fecha ISO.', []);
  // Un reloj desfasado no puede adelantar el SLA: se tolera un minuto.
  if (instante.getTime() > ahora.getTime() + 60_000) throw new ErrorValidacion('respondidoEn está en el futuro.', []);
  const chatwootConversacionId = texto(o.chatwootConversacionId, 40);
  const chatwootMensajeId = texto(o.chatwootMensajeId, 40);
  if (!chatwootConversacionId || !chatwootMensajeId) throw new ErrorValidacion('Faltan los datos de la conversación de Chatwoot.', []);
  return { respondidoEn: instante.toISOString(), chatwootConversacionId, chatwootMensajeId };
}
