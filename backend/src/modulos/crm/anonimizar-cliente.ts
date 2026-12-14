import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  APELLIDO_ANONIMIZADA,
  MOTIVO_ANONIMIZAR_MAX,
  MOTIVO_ANONIMIZAR_MIN,
  NOMBRES_ANONIMIZADA,
  confirmaAnonimizar,
  PALABRA_ANONIMIZAR,
  type AnonimizacionClienteVista,
  type BorradoAnonimizar,
  type ConteoAnonimizar,
  type ResultadoAnonimizar,
  type ResultadoChatwootAnonimizar,
  type VistaPreviaAnonimizar,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { exigirVisible } from '../../nucleo/ambito-propios';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { borrarBeneficiariosDe, borrarLeadEnTransaccion } from './casos-crm';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/** Lo que reemplaza un dato del cliente dentro de un texto que se conserva (concepto de un pago, motivo de una cita). */
export const DATO_RETIRADO = '[dato retirado]';

type Cliente = { query: <F = Record<string, unknown>>(sql: string, valores?: unknown[]) => Promise<{ rows: F[]; rowCount?: number | null }> };

/**
 * Quita de un texto los datos de la persona: cada nombre o apellido (palabras de 3 letras o más, sin importar tildes ni
 * mayúsculas), su documento, sus teléfonos (con o sin espacios, puntos o guiones entre cifras) y su correo. Lo demás del
 * texto queda igual. `null` sigue `null`.
 */
export function quitarIdentificadores(texto: string | null, identificadores: readonly string[]): string | null {
  if (texto === null || texto === '') return texto;
  let salida = texto;
  for (const patron of patronesDe(identificadores)) salida = salida.replace(patron, DATO_RETIRADO);
  return salida;
}

const VARIANTES: Record<string, string> = { a: 'aáàäâ', e: 'eéèëê', i: 'iíìïî', o: 'oóòöô', u: 'uúùüû', n: 'nñ' };

function patronesDe(identificadores: readonly string[]): RegExp[] {
  const piezas = new Set<string>();
  for (const crudo of identificadores) {
    const valor = crudo.trim();
    if (!valor) continue;
    const cifras = valor.replace(/\D/g, '');
    if (/^[+\d\s().-]+$/.test(valor) && cifras.length >= 6) {
      // Un teléfono o un documento: también sin el indicativo de Colombia.
      piezas.add(`#${cifras}`);
      if (cifras.startsWith('57') && cifras.length === 12) piezas.add(`#${cifras.slice(2)}`);
      continue;
    }
    if (valor.includes('@')) {
      piezas.add(`=${valor.toLowerCase()}`);
      continue;
    }
    for (const palabra of valor.split(/[^\p{L}\p{N}]+/u)) if ([...palabra].length >= 3) piezas.add(`~${palabra.toLowerCase()}`);
  }
  // Las más largas primero: «Mariana» antes que «Mari».
  return [...piezas]
    .sort((a, b) => b.length - a.length)
    .map(pieza => {
      const cuerpo = pieza.slice(1);
      if (pieza.startsWith('#')) return new RegExp(`(?<!\\d)${[...cuerpo].join('[\\s.\\-]?')}(?!\\d)`, 'g');
      if (pieza.startsWith('=')) return new RegExp(escapar(cuerpo), 'gi');
      const letras = [...cuerpo.normalize('NFD').replace(/\p{M}/gu, '')]
        .map(letra => (VARIANTES[letra] ? `[${VARIANTES[letra]}${VARIANTES[letra]!.toUpperCase()}]` : escapar(letra)))
        .join('');
      return new RegExp(`(?<![\\p{L}\\p{N}])${letras}(?![\\p{L}\\p{N}])`, 'giu');
    });
}

function escapar(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface FilaClienteAnonimizar {
  nombres_cifrado: string;
  primer_apellido_cifrado: string;
  segundo_apellido_cifrado: string | null;
  documento_cifrado: string | null;
  telefono_cifrado: string;
  telefono_hash: string;
  email_cifrado: string | null;
  celular_contacto_cifrado: string | null;
  anonimizada_en: Date | string | null;
  anonimizada_chatwoot_pendiente: (number | string)[] | null;
}

interface FilaLeadAnonimizar {
  id: string;
  telefono_hash: string;
  nombre_cifrado: string;
  telefono_cifrado: string;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
  documento_cifrado: string | null;
  email_cifrado: string | null;
  celular_contacto_cifrado: string | null;
}

/** Lo que se sabe del cliente y sus leads antes de anonimizar: para buscarla en Chatwoot y limpiar los textos. */
interface Huellas {
  leadIds: string[];
  /** HMAC de sus identidades (teléfono, `chatwoot:<id>`, Instagram): así la reconoce el sincronizador de Chatwoot. */
  hashes: string[];
  telefonos: string[];
  correos: string[];
  /** Contactos de Chatwoot que ya se saben por la identidad `chatwoot:<id>`. */
  contactos: number[];
  /** Todo lo que la identifica, para quitarlo de los textos que se conservan. */
  identificadores: string[];
}

/** Estados de una cita que todavía puede pasar. */
const CITA_ACTIVA = `estado IN ('propuesta', 'confirmada_local') AND inicio > now()`;
/** Estados de un cupo de la IA que ocupa la agenda. */
const RESERVA_ACTIVA = `estado IN ('apartada', 'confirmada') AND inicio > now()`;

/**
 * «Anonimizar cliente» (acción reservada `cliente:anonimizar`: Gestión del negocio y Dirección).
 *
 * Para quien pide que se borren sus datos y tiene pagos u órdenes, que se conservan (borrarla da 409). Es irreversible:
 *  - en su ficha, nombre, documento, teléfonos, correo, dirección, fecha de nacimiento, sexo, notas se
 *    reemplazan por valores anónimos; queda «Cliente anonimizada», sin contacto («No contactar»);
 *  - se borran sus leads y todo lo comercial (tareas, llamadas registradas, encuestas, cotizaciones, seguimientos, lista
 *    de espera, su lugar en los pipelines, la ficha de la IA, las personas para quienes agendó);
 *  - se conservan sus pagos (con el comprobante), sus órdenes y sus citas, sin datos personales: de los textos que
 *    quedan (concepto, motivo, descripción) se quitan su nombre, documento, teléfono y correo; las notas libres se vacían;
 *  - los documentos de categorías negocios son referencias externas y se conservan; los demás
 *    documentos que eran solo de ella se borran con su archivo;
 *  - en Chatwoot se borra cada contacto suyo con sus conversaciones; si uno no se puede, se le quita el nombre, el
 *    teléfono y el correo y queda pendiente en la ficha para reintentar o borrarlo a mano;
 *  - queda en la auditoría quién, cuándo y el motivo (sin sus datos).
 * No se hace si tiene citas o cupos de la IA por venir: primero se cancelan.
 */
@Injectable()
export class CasosAnonimizarCliente {
  private readonly log = new Logger('AnonimizarCliente');

  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: Pick<AdministracionChatwoot, 'configurada' | 'buscarContactos' | 'borrarContacto' | 'vaciarContacto'> | null,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'todas'> | null,
  ) {}

  /** `GET /clientes/:id/anonimizacion`: qué se conserva, qué se borra y qué lo impide, antes de confirmar. */
  async vistaPrevia(contexto: Contexto, id: string): Promise<VistaPreviaAnonimizar> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', id);
    const fila = await this.fila(this.db, cuentaId, id);
    const leadIds = await this.leadsDe(this.db, cuentaId, id, fila.telefono_hash);
    return {
      clienteId: id,
      anonimizacion: this.vistaAnonimizacion(fila),
      bloqueo: fila.anonimizada_en ? null : await this.bloqueo(this.db, cuentaId, id, leadIds),
      conserva: await this.conserva(this.db, cuentaId, id),
      borra: await this.borra(this.db, cuentaId, id, leadIds),
      chatwootConectado: this.chatwoot?.configurada() ?? false,
    };
  }

  /** `POST /clientes/:id/anonimizar` con `{ motivo, confirmacion }`. */
  async anonimizar(contexto: Contexto, id: string, cuerpo: unknown): Promise<ResultadoAnonimizar> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', id);
    const { motivo, confirmacion } = (cuerpo ?? {}) as { motivo?: unknown; confirmacion?: unknown };
    const motivoLimpio = typeof motivo === 'string' ? motivo.trim().replace(/\s+/g, ' ') : '';
    const detalles: { campo: string; mensaje: string }[] = [];
    if (motivoLimpio.length < MOTIVO_ANONIMIZAR_MIN || motivoLimpio.length > MOTIVO_ANONIMIZAR_MAX) {
      detalles.push({ campo: 'motivo', mensaje: `Escribe el motivo (entre ${MOTIVO_ANONIMIZAR_MIN} y ${MOTIVO_ANONIMIZAR_MAX} caracteres). Por ejemplo: «Lo pidió por WhatsApp el 3 de diciembre».` });
    }
    if (!confirmaAnonimizar(confirmacion)) detalles.push({ campo: 'confirmacion', mensaje: `Escribe ${PALABRA_ANONIMIZAR} para confirmar.` });
    if (detalles.length) throw new ErrorValidacion('Revisa el motivo y la confirmación.', detalles);

    const fila = await this.fila(this.db, cuentaId, id);
    if (fila.anonimizada_en) throw new ErrorConflicto('Este cliente ya está anonimizada.');
    const leadIds = await this.leadsDe(this.db, cuentaId, id, fila.telefono_hash);
    const bloqueo = await this.bloqueo(this.db, cuentaId, id, leadIds);
    if (bloqueo) throw new ErrorReglaNegocio(bloqueo);

    // Antes de borrar nada: sus datos para limpiar los textos y sus contactos de Chatwoot (después ya no se podrían
    // buscar). Si Chatwoot está conectado y no responde, no se cambia nada.
    const huellas = await this.huellas(cuentaId, id, fila, leadIds);
    const contactos = await this.contactosChatwoot(cuentaId, id, huellas);
    const conserva = await this.conserva(this.db, cuentaId, id);
    const borra = await this.borra(this.db, cuentaId, id, leadIds);
    const motivoAuditoria = quitarIdentificadores(motivoLimpio, huellas.identificadores)!;

    const en = await this.db.transaccion(async (cliente) => this.aplicar(cliente as unknown as Cliente, cuentaId, id, huellas, contactos));
    const chatwoot = await this.borrarEnChatwoot(cuentaId, id, contactos);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cliente_anonimizado',
      recurso: 'cliente',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: {
        motivo: motivoAuditoria,
        conserva: { ...conserva },
        borra: { ...borra },
        chatwoot: { conectado: chatwoot.conectado, contactosBorrados: chatwoot.borrados, contactosPendientes: chatwoot.pendientes },
      },
    });
    return { clienteId: id, anonimizacion: { en, chatwootPendientes: chatwoot.pendientes }, conserva, borra, chatwoot };
  }

  /** `POST /clientes/:id/anonimizar/chatwoot`: vuelve a intentar borrar los contactos de Chatwoot que quedaron pendientes. */
  async reintentarChatwoot(contexto: Contexto, id: string): Promise<ResultadoAnonimizar> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'cliente', id);
    const fila = await this.fila(this.db, cuentaId, id);
    if (!fila.anonimizada_en) throw new ErrorConflicto('Este cliente no está anonimizada.');
    const pendientes = (fila.anonimizada_chatwoot_pendiente ?? []).map(Number);
    const chatwoot = await this.borrarEnChatwoot(cuentaId, id, pendientes);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'cliente_anonimizado_chatwoot',
      recurso: 'cliente',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { conectado: chatwoot.conectado, contactosBorrados: chatwoot.borrados, contactosPendientes: chatwoot.pendientes },
    });
    return {
      clienteId: id,
      anonimizacion: { en: new Date(fila.anonimizada_en).toISOString(), chatwootPendientes: chatwoot.pendientes },
      conserva: await this.conserva(this.db, cuentaId, id),
      borra: { leads: 0, documentos: 0, cotizaciones: 0, seguimientos: 0 },
      chatwoot,
    };
  }

  //***************************************************//
  //****  Lo que se lee                            ****//
  //***************************************************//

  private async fila(db: Pick<BaseDatos, 'query'>, cuentaId: string, id: string): Promise<FilaClienteAnonimizar> {
    const fila = (
      await db.query<FilaClienteAnonimizar>(
        `SELECT nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, documento_cifrado, telefono_cifrado, telefono_hash,
                email_cifrado, celular_contacto_cifrado,
                anonimizada_en, anonimizada_chatwoot_pendiente
           FROM clientes WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    return fila;
  }

  private vistaAnonimizacion(fila: FilaClienteAnonimizar): AnonimizacionClienteVista | null {
    if (!fila.anonimizada_en) return null;
    return { en: new Date(fila.anonimizada_en).toISOString(), chatwootPendientes: (fila.anonimizada_chatwoot_pendiente ?? []).map(Number) };
  }

  /** Sus leads: los que pasaron a ser ella y el que tiene su mismo teléfono. */
  private async leadsDe(db: Pick<BaseDatos, 'query'>, cuentaId: string, id: string, telefonoHash: string): Promise<string[]> {
    const filas = await db.query<{ id: string }>(
      `SELECT id FROM leads WHERE cuenta_id = $1 AND (cliente_id = $2 OR telefono_hash = $3) ORDER BY id`,
      [cuentaId, id, telefonoHash],
    );
    return filas.rows.map(f => f.id);
  }

  /** Citas o cupos de la IA por venir: primero se cancelan, para que nadie la espere ni se le escriba. */
  private async bloqueo(db: Pick<BaseDatos, 'query'>, cuentaId: string, id: string, leadIds: string[]): Promise<string | null> {
    const fila = (
      await db.query<{ citas: number; reservas: number }>(
        `SELECT (SELECT count(*)::int FROM citas WHERE cuenta_id = $1 AND cliente_id = $2 AND ${CITA_ACTIVA}) AS citas,
                (SELECT count(*)::int FROM agenda_ia_reservas WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[])) AND ${RESERVA_ACTIVA}) AS reservas`,
        [cuentaId, id, leadIds],
      )
    ).rows[0];
    const citas = fila?.citas ?? 0;
    const reservas = fila?.reservas ?? 0;
    if (citas === 0 && reservas === 0) return null;
    const partes: string[] = [];
    if (citas > 0) partes.push(citas === 1 ? '1 cita por venir' : `${citas} citas por venir`);
    if (reservas > 0) partes.push(reservas === 1 ? '1 cupo apartado por la IA' : `${reservas} cupos apartados por la IA`);
    const verbo = citas + reservas > 1 ? 'Cancélalos' : citas === 1 ? 'Cancélala' : 'Cancélalo';
    return `Tiene ${partes.join(' y ')}. ${verbo} en la Agenda antes de anonimizarla, para que nadie la espere ni se le escriba.`;
  }

  private async conserva(db: Pick<BaseDatos, 'query'>, cuentaId: string, id: string): Promise<ConteoAnonimizar> {
    const fila = (
      await db.query<ConteoAnonimizar>(
        `SELECT (SELECT count(*)::int FROM pagos WHERE cuenta_id = $1 AND cliente_id = $2) AS pagos,
                (SELECT count(*)::int FROM comprobantes c JOIN pagos p ON p.id = c.pago_id WHERE p.cuenta_id = $1 AND p.cliente_id = $2) AS comprobantes,
                (SELECT count(*)::int FROM ordenes_servicio WHERE cuenta_id = $1 AND cliente_id = $2) AS ordenes,
                (SELECT count(*)::int FROM citas WHERE cuenta_id = $1 AND cliente_id = $2) AS citas,
                (SELECT count(DISTINCT d.id)::int FROM documental_documentos d
                   JOIN documental_categorias c ON c.codigo = d.categoria
                   JOIN documental_documento_personas dp ON dp.documento_id = d.id
                   JOIN documental_personas pe ON pe.id = dp.persona_id
                  WHERE pe.cuenta_id = $1 AND pe.cliente_id = $2 AND c.negocio) AS "documentosReservados"`,
        [cuentaId, id],
      )
    ).rows[0];
    return { pagos: fila?.pagos ?? 0, comprobantes: fila?.comprobantes ?? 0, ordenes: fila?.ordenes ?? 0, citas: fila?.citas ?? 0, documentosReservados: fila?.documentosReservados ?? 0 };
  }

  private async borra(db: Pick<BaseDatos, 'query'>, cuentaId: string, id: string, leadIds: string[]): Promise<BorradoAnonimizar> {
    const fila = (
      await db.query<{ documentos: number; cotizaciones: number; seguimientos: number }>(
        `SELECT (SELECT count(*)::int FROM (${SQL_DOCUMENTOS_SOLO_SUYOS}) d) AS documentos,
                (SELECT count(*)::int FROM cotizaciones WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))) AS cotizaciones,
                (SELECT count(*)::int FROM tareas_contacto WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[])))
                + (SELECT count(*)::int FROM interacciones WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[])))
                + (SELECT count(*)::int FROM encuestas_csat WHERE cuenta_id = $1 AND cliente_id = $2)
                + (SELECT count(*)::int FROM instancias_protocolo WHERE cuenta_id = $1 AND cliente_id = $2)
                + (SELECT count(*)::int FROM lista_espera WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))) AS seguimientos`,
        [cuentaId, id, leadIds],
      )
    ).rows[0];
    return { leads: leadIds.length, documentos: fila?.documentos ?? 0, cotizaciones: fila?.cotizaciones ?? 0, seguimientos: fila?.seguimientos ?? 0 };
  }

  /** Lo que la identifica, descifrado una sola vez y solo en memoria. */
  private async huellas(cuentaId: string, clienteId: string, fila: FilaClienteAnonimizar, leadIds: string[]): Promise<Huellas> {
    const abrir = (valor: string | null) => this.cifrador.abrir(valor);
    const leads = leadIds.length
      ? (
          await this.db.query<FilaLeadAnonimizar>(
            `SELECT id, telefono_hash, nombre_cifrado, telefono_cifrado, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado,
                    documento_cifrado, email_cifrado, celular_contacto_cifrado
               FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
            [cuentaId, leadIds],
          )
        ).rows
      : [];
    const identidades = leadIds.length
      ? (await this.db.query<{ identidad_hash: string }>(`SELECT identidad_hash FROM leads_identidades WHERE cuenta_id = $1 AND lead_id = ANY($2::uuid[])`, [cuentaId, leadIds])).rows
      : [];
    const telefonos = new Set<string>();
    const correos = new Set<string>();
    const contactos = new Set<number>();
    const identificadores: string[] = [];
    const sumarTelefono = (valor: string | null) => {
      if (!valor) return;
      const chatwoot = /^chatwoot:(\d+)$/.exec(valor);
      if (chatwoot) contactos.add(Number(chatwoot[1]));
      else if (/^\+\d{8,15}$/.test(valor)) telefonos.add(valor);
      if (!/^[a-z]+:/.test(valor)) identificadores.push(valor);
    };
    const sumarCorreo = (valor: string | null) => {
      if (!valor) return;
      correos.add(valor.toLowerCase());
      identificadores.push(valor);
    };
    const sumar = (valor: string | null) => {
      if (valor) identificadores.push(valor);
    };
    sumar(abrir(fila.nombres_cifrado));
    sumar(abrir(fila.primer_apellido_cifrado));
    sumar(abrir(fila.segundo_apellido_cifrado));
    sumar(abrir(fila.documento_cifrado));
    sumarTelefono(abrir(fila.telefono_cifrado));
    sumarTelefono(abrir(fila.celular_contacto_cifrado));
    sumarCorreo(abrir(fila.email_cifrado));
    for (const lead of leads) {
      sumar(abrir(lead.nombre_cifrado));
      sumar(abrir(lead.nombres_cifrado));
      sumar(abrir(lead.primer_apellido_cifrado));
      sumar(abrir(lead.segundo_apellido_cifrado));
      sumar(abrir(lead.documento_cifrado));
      sumarTelefono(abrir(lead.telefono_cifrado));
      sumarTelefono(abrir(lead.celular_contacto_cifrado));
      sumarCorreo(abrir(lead.email_cifrado));
    }
    return {
      leadIds,
      hashes: [...new Set([fila.telefono_hash, ...leads.map(l => l.telefono_hash), ...identidades.map(i => i.identidad_hash)])],
      telefonos: [...telefonos],
      correos: [...correos],
      contactos: [...contactos],
      // La dirección no: partida en palabras («calle», «norte») quitaría de más. Se borra de la ficha y del lead.
      identificadores,
    };
  }

  /**
   * Sus contactos de Chatwoot: los de las conversaciones que el CRM ya le asocia (por su identidad o por la ficha del CRM
   * en la conversación), los de la identidad `chatwoot:<id>` y los que Chatwoot encuentra con su mismo teléfono o correo.
   * Con Chatwoot conectado, si la búsqueda falla, no se sigue: después ya no habría con qué buscarla.
   */
  private async contactosChatwoot(cuentaId: string, clienteId: string, huellas: Huellas): Promise<number[]> {
    const encontrados = new Set<number>(huellas.contactos);
    if (await this.esCuentaDeChatwoot(cuentaId)) {
      const ids = new Set([clienteId, ...huellas.leadIds].map(i => i.toLowerCase()));
      const hashes = new Set(huellas.hashes);
      for (const c of this.sincronizador?.todas() ?? []) {
        if (c.contactoId === null) continue;
        if ((c.identidadHash && hashes.has(c.identidadHash)) || (c.ficha && ids.has(c.ficha.id.toLowerCase()))) encontrados.add(c.contactoId);
      }
    }
    if (this.chatwoot?.configurada()) {
      try {
        for (const telefono of huellas.telefonos) {
          for (const c of await this.chatwoot.buscarContactos(telefono)) if (c.telefono === telefono) encontrados.add(c.id);
        }
        for (const correo of huellas.correos) {
          for (const c of await this.chatwoot.buscarContactos(correo)) if (c.correo === correo) encontrados.add(c.id);
        }
      } catch (error) {
        this.log.warn(`No se pudo buscar en Chatwoot al anonimizar: ${(error as Error).message}`);
        throw new ErrorConflicto('No pudimos revisar Chatwoot para encontrar sus conversaciones. No se cambió nada: inténtalo de nuevo en unos minutos.');
      }
    }
    return [...encontrados].sort((a, b) => a - b);
  }

  private cuentaChatwoot: { id: string | null; expira: number } | null = null;

  /** El sincronizador lee la cuenta de Chatwoot del negocio principal (la primera activa), como las conversaciones. */
  private async esCuentaDeChatwoot(cuentaId: string): Promise<boolean> {
    if (!this.sincronizador) return false;
    const ahora = Date.now();
    if (!this.cuentaChatwoot || ahora >= this.cuentaChatwoot.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaChatwoot = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaChatwoot.id === cuentaId;
  }

  //***************************************************//
  //****  Lo que se escribe                        ****//
  //***************************************************//

  /** Todo en la base, en una transacción. Devuelve cuándo quedó anonimizada (ISO). */
  private async aplicar(cliente: Cliente, cuentaId: string, id: string, huellas: Huellas, contactos: number[]): Promise<string> {
    const leads = huellas.leadIds;
    const limpiar = (texto: string | null) => quitarIdentificadores(texto, huellas.identificadores);

    // 1. Lo que se conserva, sin datos personales.
    for (const pago of (await cliente.query<{ id: string; concepto: string; motivo_rechazo: string | null }>(
      `SELECT id, concepto, motivo_rechazo FROM pagos WHERE cuenta_id = $1 AND cliente_id = $2`,
      [cuentaId, id],
    )).rows) {
      await cliente.query(`UPDATE pagos SET concepto = $2, motivo_rechazo = $3 WHERE id = $1`, [pago.id, limpiar(pago.concepto), limpiar(pago.motivo_rechazo)]);
    }
    // El archivo del comprobante es el soporte contable y se conserva; su nombre, que puede llevar el de ella, no.
    await cliente.query(
      `UPDATE comprobantes c SET nombre_archivo = 'comprobante' || coalesce(substring(c.nombre_archivo from '(\\.[A-Za-z0-9]{1,8})$'), '')
         FROM pagos p WHERE p.id = c.pago_id AND p.cuenta_id = $1 AND p.cliente_id = $2`,
      [cuentaId, id],
    );
    await cliente.query(`UPDATE ordenes_servicio SET notas = NULL WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);
    for (const item of (await cliente.query<{ id: string; descripcion: string }>(
      `SELECT i.id, i.descripcion FROM items_orden i JOIN ordenes_servicio o ON o.id = i.orden_id WHERE o.cuenta_id = $1 AND o.cliente_id = $2`,
      [cuentaId, id],
    )).rows) {
      await cliente.query(`UPDATE items_orden SET descripcion = $2 WHERE id = $1`, [item.id, limpiar(item.descripcion)]);
    }
    for (const cita of (await cliente.query<{ id: string; motivo: string | null }>(`SELECT id, motivo FROM citas WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id])).rows) {
      await cliente.query(`UPDATE citas SET motivo = $2 WHERE id = $1`, [cita.id, limpiar(cita.motivo)]);
    }

    // 2. Documentos: los reservados (referencias externas) se conservan sin ella en el título; los
    // demás que eran solo suyos se borran con su archivo. Luego se va su persona del módulo (y con ella el vínculo).
    for (const doc of (await cliente.query<{ id: string; titulo: string; descripcion: string | null }>(
      `SELECT DISTINCT d.id, d.titulo, d.descripcion FROM documental_documentos d
         JOIN documental_categorias c ON c.codigo = d.categoria
         JOIN documental_documento_personas dp ON dp.documento_id = d.id
         JOIN documental_personas pe ON pe.id = dp.persona_id
        WHERE pe.cuenta_id = $1 AND pe.cliente_id = $2 AND c.negocio`,
      [cuentaId, id],
    )).rows) {
      await cliente.query(`UPDATE documental_documentos SET titulo = $2, descripcion = $3 WHERE id = $1`, [doc.id, limpiar(doc.titulo), limpiar(doc.descripcion)]);
    }
    await cliente.query(`DELETE FROM documental_documentos WHERE id IN (${SQL_DOCUMENTOS_SOLO_SUYOS})`, [cuentaId, id]);
    await cliente.query(`DELETE FROM documental_personas WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);

    // 3. Lo comercial y de seguimiento, borrado.
    for (const tabla of ['tareas_contacto', 'interacciones', 'cotizaciones', 'lista_espera', 'exclusion_ya_gestionado']) {
      await cliente.query(`DELETE FROM ${tabla} WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))`, [cuentaId, id, leads]);
    }
    for (const tabla of ['encuestas_csat', 'instancias_protocolo', 'excepciones_acoso', 'posibles_clientes', 'pipeline_posiciones', 'pipeline_movimientos', 'pipeline_acciones_pendientes', 'etiqueta_acciones_pendientes', 'segmentos_campana_personas', 'disparador_ejecuciones']) {
      await cliente.query(`DELETE FROM ${tabla} WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);
    }
    await cliente.query(`DELETE FROM autorizaciones_comerciales WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])`, [cuentaId, huellas.hashes]);
    await cliente.query(`DELETE FROM ficha_ia_campos WHERE cuenta_id = $1 AND persona_tipo = 'cliente' AND persona_id = $2`, [cuentaId, id]);
    await borrarBeneficiariosDe(cliente, cuentaId, 'cliente', id);

    // 4. Registros que se cuentan (campañas, cupos de la IA, conversiones a Meta, cargas): quedan sin ella.
    await cliente.query(
      `UPDATE envios_campana SET cliente_id = NULL, lead_id = NULL, contenido_cifrado = NULL WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))`,
      [cuentaId, id, leads],
    );
    await cliente.query(
      `UPDATE agenda_ia_reservas SET cliente_id = NULL, lead_id = NULL, nota = NULL, beneficiario_id = NULL
        WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))`,
      [cuentaId, id, leads],
    );
    await cliente.query(
      `UPDATE meta_capi_envios SET cliente_id = NULL, lead_id = NULL, chatwoot_contacto_id = NULL WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]))`,
      [cuentaId, id, leads],
    );
    await cliente.query(
      `UPDATE cargas_base_filas SET cliente_id = NULL, lead_id = NULL, telefono_cifrado = NULL, nombre_cifrado = NULL, nota_cifrada = NULL,
              telefono_hash = 'anon:' || md5(carga_id::text || ':' || linea::text)
        WHERE cuenta_id = $1 AND (cliente_id = $2 OR lead_id = ANY($3::uuid[]) OR telefono_hash = ANY($4::text[]))`,
      [cuentaId, id, leads, huellas.hashes],
    );
    await cliente.query(`UPDATE cargas_clientes_filas SET datos_cifrado = NULL, cliente_id = NULL WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, id]);
    await cliente.query(`UPDATE redes_comentarios SET autor_cifrado = NULL WHERE cuenta_id = $1 AND lead_id = ANY($2::uuid[])`, [cuentaId, leads]);

    // 5. Sus leads, con lo que cuelga de ellos (identidades, puntajes, pipeline…).
    for (const leadId of leads) await borrarLeadEnTransaccion(cliente, cuentaId, leadId);

    // 6. La ficha: valores anónimos y sin contacto.
    const hecho = await cliente.query<{ en: Date | string }>(
      `UPDATE clientes SET
         nombres_cifrado = $3, primer_apellido_cifrado = $4, segundo_apellido_cifrado = NULL,
         tipo_documento = NULL, documento_cifrado = NULL, documento_hash = NULL,
         telefono_cifrado = $5, telefono_hash = 'anon:' || md5(id::text),
         email_cifrado = NULL, fecha_nacimiento = NULL, sexo_genero = NULL, direccion_cifrado = NULL, notas_comerciales = NULL,
         celular_contacto_cifrado = NULL, carga_id = NULL, estado = 'no_contactar',
         anonimizada_en = now(), anonimizada_chatwoot_pendiente = $6::bigint[]
       WHERE id = $1 AND cuenta_id = $2 AND anonimizada_en IS NULL
       RETURNING anonimizada_en AS en`,
      [id, cuentaId, this.cifrador.cifrar(NOMBRES_ANONIMIZADA), this.cifrador.cifrar(APELLIDO_ANONIMIZADA), this.cifrador.cifrar(''), contactos],
    );
    const en = hecho.rows[0]?.en;
    if (!en) throw new ErrorConflicto('Este cliente ya está anonimizada.');
    return new Date(en).toISOString();
  }

  /**
   * Borra cada contacto en Chatwoot (con sus conversaciones). El que no se pueda borrar se intenta vaciar (nombre,
   * teléfono y correo) y queda pendiente en la ficha. Sin Chatwoot conectado, todos quedan pendientes.
   */
  private async borrarEnChatwoot(cuentaId: string, id: string, contactos: number[]): Promise<ResultadoChatwootAnonimizar> {
    const conectado = this.chatwoot?.configurada() ?? false;
    const pendientes: number[] = [];
    let borrados = 0;
    for (const contacto of contactos) {
      if (!conectado || !this.chatwoot) {
        pendientes.push(contacto);
        continue;
      }
      try {
        await this.chatwoot.borrarContacto(contacto);
        borrados += 1;
      } catch (error) {
        this.log.warn(`No se pudo borrar el contacto ${contacto} de Chatwoot: ${(error as Error).message}`);
        pendientes.push(contacto);
        await this.chatwoot.vaciarContacto(contacto, `${NOMBRES_ANONIMIZADA} ${APELLIDO_ANONIMIZADA}`).catch((otro: unknown) => {
          this.log.warn(`Tampoco se pudo vaciar el contacto ${contacto}: ${(otro as Error).message}`);
        });
      }
    }
    await this.db.query(`UPDATE clientes SET anonimizada_chatwoot_pendiente = $3::bigint[] WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, pendientes]);
    return { conectado, borrados, pendientes };
  }
}

/** Documentos no reservados que tienen al cliente ($2 de la cuenta $1) como su única persona. */
const SQL_DOCUMENTOS_SOLO_SUYOS = `SELECT d.id FROM documental_documentos d
   JOIN documental_categorias c ON c.codigo = d.categoria
   JOIN documental_documento_personas dp ON dp.documento_id = d.id
   JOIN documental_personas pe ON pe.id = dp.persona_id
  WHERE pe.cuenta_id = $1 AND pe.cliente_id = $2 AND NOT c.negocio
    AND NOT EXISTS (SELECT 1 FROM documental_documento_personas otra WHERE otra.documento_id = d.id AND otra.persona_id <> pe.id)`;
