import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CAMPOS_FICHA_IDENTIDAD,
  FUENTES_FICHA_IA,
  LIMITES_IA,
  TIPOS_DOCUMENTO,
  elementosEfectivosIa,
  faltanFicha,
  validacionDeCampoFicha,
  validarCampoFicha,
  type BeneficiarioIa,
  type CampoFichaVista,
  type ElementoEfectivoIa,
  type FichaIa,
  type FilaElementoIa,
  type FuenteFichaIa,
  type ReservaVivaFichaIa,
  type RespuestaBeneficiarioIa,
  type RespuestaFichaIa,
  type TipoPersonaFichaIa,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { leerDocumento, leerElementos, type Consultable } from './repositorio-ia';
import { hoyBogota } from './tiempo-ia';
import { isoBogota } from '../agenda-ia/motor-agenda-ia';
import { celularDeContacto } from '../crm/casos-crm';

/** El lead o el cliente de la conversación (quien escribe). */
export interface PersonaFicha {
  tipo: 'lead' | 'cliente';
  id: string;
}

/** De quién es una ficha: quien escribe o el beneficiario. */
export interface PersonaConFicha {
  tipo: TipoPersonaFichaIa;
  id: string;
}

interface FilaBeneficiario {
  id: string;
  solicitante_tipo: 'lead' | 'cliente';
  solicitante_id: string;
  relacion: string;
  chatwoot_conversacion_id: string;
  creada_en: Date | string;
}

const SQL_BENEFICIARIO = `SELECT id, solicitante_tipo, solicitante_id, relacion, chatwoot_conversacion_id, creada_en FROM ia_beneficiarios`;

const ID_CHATWOOT = /^\d{1,40}$/;

/** Para comparar el nombre del servicio de la ficha con el del catálogo: minúsculas, sin tildes ni espacios de más. */
function nombreComparable(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * los campos de la ficha que en un lead pasan también a sus columnas (la ficha del lead en el CRM y la
 * de Chatwoot): la identidad de la 056, la fecha de nacimiento, el correo, la dirección, el celular de contacto (061) y el
 * servicio de interés (`servicio_interes_id`, por su nombre del catálogo). La ciudad no tiene columna.
 */
export const CAMPOS_FICHA_EN_LEAD: readonly string[] = [...CAMPOS_FICHA_IDENTIDAD, 'fechaNacimiento', 'correo', 'celular', 'direccion', 'servicioInteres'];
/** un correo con forma de correo (sin espacios, con @ y dominio con punto). */
const CORREO_FICHA = /^[^\s@<>()[\],;:"]{1,64}@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;

/**
 * la forma exacta de los campos nuevos de la ficha (la del contrato es solo texto o fecha): el correo en minúsculas,
 * el celular como lo guarda la ficha de contacto (`celularDeContacto`: nunca un usuario) y una fecha de nacimiento pasada
 * y de una edad posible. `null`: el campo no tiene regla propia. Pura.
 */
export function formaCampoNuevo(campo: string, valor: string, hoy: string): { valor: string } | { error: string } | null {
  if (campo === 'correo') {
    const v = valor.trim().toLowerCase();
    return CORREO_FICHA.test(v) ? { valor: v } : { error: 'No tiene la forma de un correo.' };
  }
  if (campo === 'celular') {
    const v = celularDeContacto(valor);
    return v ? { valor: v } : { error: 'Celular no válido: 10 cifras que empiecen por 3, o «+» con el indicativo.' };
  }
  if (campo === 'fechaNacimiento') {
    if (valor >= hoy) return { error: 'La fecha de nacimiento tiene que ser pasada.' };
    const anios = Number(hoy.slice(0, 4)) - Number(valor.slice(0, 4));
    return anios > 0 && anios <= 120 ? { valor } : { error: 'No es una fecha de nacimiento posible.' };
  }
  return null;
}

/** Columnas de identidad de la 056 (lead) y de `clientes`: mismos nombres. */
interface FilaIdentidad {
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
  tipo_documento: string | null;
  documento_cifrado: string | null;
  fecha_nacimiento: Date | string | null;
  /** el servicio de interés del lead (`leads.servicio_interes_id`), por su nombre del catálogo. Solo leads. */
  servicio?: string | null;
}

/**
 * MODULO-IA : la ficha del cliente, «lo que ya sé de ella», persistente en el CRM y cifrada. Antes vivía
 * 24 h en Redis (agente). El agente la lee en cada turno y la actualiza campo por campo con su origen; el panel la ve.
 *
 * Reutiliza lo que ya había: en un lead, nombres, apellidos y documento se escriben también en sus columnas de la 056
 * (la ficha y la conversión a cliente); en un cliente, sus columnas no se tocan (las cura el equipo). Al leer, un
 * campo de identidad que no está en la ficha se toma de esas columnas (`fuente: 'crm'`).
 *
 * La auditoría guarda qué campos cambiaron, la fuente y el turno; nunca los valores.
 */
@Injectable()
export class CasosFichaIa {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
  ) {}

  async leer(cuentaId: string, persona: PersonaConFicha): Promise<FichaIa> {
    await this.exigirPersona(cuentaId, persona);
    return this.armar(this.db, cuentaId, persona);
  }

  /**
   * R14 (batería de regresión, caso «memoria»): la ficha que lee el agente en cada turno. De un lead o un cliente
   * (quien escribe) trae además sus reservas vivas de la agenda de la IA (apartadas o confirmadas, por venir), de CUALQUIER
   * conversación: la reserva es de la persona, no de la conversación. Antes el agente solo veía la reserva que recordaba en
   * Redis por conversación y, si ella volvía por otra, le decía que no tenía cupo y podía apartarle otro. Las reservas de
   * un beneficiario (la cita para otra persona) no van: son de ella, no de quien escribe. De un cliente cuentan también
   * las que apartó cuando era su lead (`leads.cliente_id`): el contexto la identifica como cliente desde la conversión.
   */
  async leerParaAgente(cuentaId: string, persona: PersonaConFicha): Promise<FichaIa> {
    const ficha = await this.leer(cuentaId, persona);
    if (persona.tipo !== 'lead' && persona.tipo !== 'cliente') return ficha;
    const dePersona =
      persona.tipo === 'lead' ? 'lead_id = $2' : '(cliente_id = $2 OR lead_id IN (SELECT id FROM leads WHERE cuenta_id = $1 AND cliente_id = $2))';
    const filas = await this.db.query<{ id: string; inicio: Date | string; fin: Date | string; estado: 'apartada' | 'confirmada'; servicio: string | null }>(
      `SELECT id, inicio, fin, estado, servicio FROM agenda_ia_reservas
        WHERE cuenta_id = $1 AND ${dePersona} AND beneficiario_id IS NULL AND estado IN ('apartada', 'confirmada') AND inicio > now()
        ORDER BY inicio, id LIMIT 5`,
      [cuentaId, persona.id],
    );
    const reservas: ReservaVivaFichaIa[] = filas.rows.map(f => ({
      id: f.id,
      inicio: isoBogota(new Date(f.inicio)),
      fin: isoBogota(new Date(f.fin)),
      estado: f.estado,
      servicio: f.servicio,
    }));
    return { ...ficha, reservas };
  }

  async actualizar(cuentaId: string, cuerpo: unknown, solicitudId: string = randomUUID()): Promise<RespuestaFichaIa> {
    const o = objeto(cuerpo);
    const persona = leerPersona(o.persona, { beneficiario: true });
    if (!Array.isArray(o.campos) || o.campos.length === 0) throw new ErrorValidacion('Faltan los campos.', [{ campo: 'campos', mensaje: 'Una lista de campos.' }]);
    if (o.campos.length > LIMITES_IA.camposFichaPorPeticion) {
      throw new ErrorValidacion('Demasiados campos.', [{ campo: 'campos', mensaje: `Hasta ${LIMITES_IA.camposFichaPorPeticion} por petición.` }]);
    }
    await this.exigirPersona(cuentaId, persona);
    const entradas = (o.campos as unknown[]).map((c, i) => leerEntrada(c, i));
    return this.escribirCampos(cuentaId, persona, entradas, solicitudId, null);
  }

  /**
   * Escribe los campos de una ficha, cada uno validado aparte (lo que no pasa va a `rechazados`). Lo usan el agente
   * (`actualizar`, `actorId` null) y el equipo desde la ficha de Chatwoot (fuente `equipo`).
   */
  private async escribirCampos(
    cuentaId: string,
    persona: PersonaConFicha,
    entradas: EntradaFicha[],
    solicitudId: string,
    actorId: string | null,
  ): Promise<RespuestaFichaIa> {
    const datosAgendar = await this.datosAgendar(this.db, cuentaId);
    const actual = await this.armar(this.db, cuentaId, persona);
    // El tipo de documento primero: el número se valida con él.
    entradas.sort((a, b) => Number(b.campo === 'tipoDocumento') - Number(a.campo === 'tipoDocumento'));
    let tipoDocumento = actual.campos['tipoDocumento']?.valor ?? null;
    const rechazados: { campo: string; mensaje: string }[] = [];
    const escritos: { campo: string; borrado: boolean; fuente: FuenteFichaIa; turnoId: string | null }[] = [];
    // lo que la IA ya había escrito en esta ficha (sin lo que el CRM sabe por su cuenta): con eso se sabe si una
    // columna del lead la llenó la IA (se puede actualizar) o la cambió una persona del equipo (no se pisa).
    const deLaIa: Record<string, { valor: string }> = persona.tipo === 'lead' ? await this.camposGuardados(this.db, cuentaId, persona) : {};
    const enLead: string[] = [];
    const protegidos: string[] = [];
    const hoy = hoyBogota();

    await this.db.transaccion(async cliente => {
      for (const e of entradas) {
        const base = validacionDeCampoFicha(e.campo, datosAgendar);
        // La ficha admite además TI y RC como tipos de documento.
        const validacion =
          base && e.campo === 'tipoDocumento' && base.tipo === 'opcion'
            ? { ...base, opciones: [...new Set([...(base.opciones ?? []), 'TI', 'RC'])] }
            : base;
        if (!validacion) {
          rechazados.push({ campo: e.campo, mensaje: 'Campo desconocido: no es un campo de la ficha ni un dato para agendar publicado.' });
          continue;
        }
        if (e.valor === null) {
          await cliente.query(`DELETE FROM ficha_ia_campos WHERE cuenta_id = $1 AND persona_tipo = $2 AND persona_id = $3 AND campo = $4`, [cuentaId, persona.tipo, persona.id, e.campo]);
          escritos.push({ campo: e.campo, borrado: true, fuente: e.fuente, turnoId: e.turnoId });
          continue;
        }
        const deForma = validarCampoFicha(e.campo, e.valor, validacion, tipoDocumento);
        // el correo, el celular y la fecha de nacimiento, además, con su forma exacta (si el negocio no los publicó
        // como «dato para agendar» con su propia validación).
        const propia = 'error' in deForma || datosAgendar.some(d => d.clave === e.campo) ? null : formaCampoNuevo(e.campo, deForma.valor, hoy);
        const r = propia ?? deForma;
        if ('error' in r) {
          rechazados.push({ campo: e.campo, mensaje: r.error });
          continue;
        }
        if (e.campo === 'tipoDocumento') tipoDocumento = r.valor;
        await cliente.query(
          `INSERT INTO ficha_ia_campos (cuenta_id, persona_tipo, persona_id, campo, valor_cifrado, fuente, chatwoot_conversacion_id, chatwoot_mensaje_id, turno_id, actualizado_por, actualizado_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
           ON CONFLICT (cuenta_id, persona_tipo, persona_id, campo) DO UPDATE SET
             valor_cifrado = EXCLUDED.valor_cifrado, fuente = EXCLUDED.fuente, chatwoot_conversacion_id = EXCLUDED.chatwoot_conversacion_id,
             chatwoot_mensaje_id = EXCLUDED.chatwoot_mensaje_id, turno_id = EXCLUDED.turno_id, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
          [cuentaId, persona.tipo, persona.id, e.campo, this.cifrador.cifrar(r.valor), e.fuente, e.chatwootConversacionId, e.chatwootMensajeId, e.turnoId, actorId],
        );
        // La tabla `leads` admite CC, CE, PA y TI (056), no el RC: con RC, el tipo y el número quedan
        // solo en la ficha y el lead no se toca en esos dos campos (sin 500 por el CHECK).
        const documentoDelLead = !['tipoDocumento', 'numeroDocumento'].includes(e.campo) || (TIPOS_DOCUMENTO as readonly string[]).includes(tipoDocumento ?? 'CC');
        if (persona.tipo === 'lead' && CAMPOS_FICHA_EN_LEAD.includes(e.campo) && documentoDelLead) {
          const enColumna = await this.escribirEnLead(cliente, cuentaId, persona.id, e.campo, r.valor, deLaIa);
          if (enColumna === 'escrito') {
            enLead.push(e.campo);
            // La pareja del documento que sigue en esta misma petición ve lo que se acaba de escribir como de la IA.
            deLaIa[e.campo] = { valor: r.valor };
          }
          else if (enColumna === 'protegido') protegidos.push(e.campo);
        }
        escritos.push({ campo: e.campo, borrado: false, fuente: e.fuente, turnoId: e.turnoId });
      }
    });
    if (escritos.length) {
      await this.auditor.registrar({
        cuentaId,
        actorId,
        accion: 'ficha_ia_actualizada',
        recurso: persona.tipo,
        recursoId: persona.id,
        solicitudId,
        despues: {
          campos: escritos.map(e => e.campo),
          borrados: escritos.filter(e => e.borrado).map(e => e.campo),
          fuentes: [...new Set(escritos.map(e => e.fuente))],
          turnos: [...new Set(escritos.map(e => e.turnoId).filter(Boolean))],
          rechazados: rechazados.map(r => r.campo),
          // lo que pasó a las columnas del lead y lo que no se pisó porque lo cambió una persona del equipo.
          ...(enLead.length ? { enLead } : {}),
          ...(protegidos.length ? { protegidos } : {}),
        },
      });
    }
    return { ...(await this.armar(this.db, cuentaId, persona)), rechazados };
  }

  //*****************************************//
  //****  Apoyo                           ****//
  //*****************************************//

  /**
   * Los «Datos para agendar» publicados y activos, con su validación efectiva: los fijos (`DATOS_AGENDAR_FIJOS`, siempre
   * exigidos) y los que sumó el negocio en el módulo IA. Es la misma lista que recibe el agente en su configuración.
   */
  async datosAgendar(db: Consultable, cuentaId: string): Promise<ElementoEfectivoIa<'dato_agendar'>[]> {
    const filas = (await leerElementos(db, cuentaId, 'publicada', 'dato_agendar')) as FilaElementoIa<'dato_agendar'>[];
    return elementosEfectivosIa('dato_agendar', filas, true);
  }

  /** Los campos guardados de una ficha, descifrados (sin lo que el CRM ya sabe de la persona). */
  private async camposGuardados(db: Consultable, cuentaId: string, persona: PersonaConFicha): Promise<Record<string, CampoFichaVista>> {
    const filas = await db.query<{ campo: string; valor_cifrado: string; fuente: FuenteFichaIa; turno_id: string | null; chatwoot_mensaje_id: string | null; actualizado_en: Date }>(
      `SELECT campo, valor_cifrado, fuente, turno_id, chatwoot_mensaje_id, actualizado_en FROM ficha_ia_campos
        WHERE cuenta_id = $1 AND persona_tipo = $2 AND persona_id = $3 ORDER BY campo`,
      [cuentaId, persona.tipo, persona.id],
    );
    const campos: Record<string, CampoFichaVista> = {};
    for (const f of filas.rows) {
      campos[f.campo] = {
        valor: this.cifrador.descifrar(f.valor_cifrado),
        fuente: f.fuente,
        turnoId: f.turno_id,
        chatwootMensajeId: f.chatwoot_mensaje_id,
        actualizadoEn: new Date(f.actualizado_en).toISOString(),
      };
    }
    return campos;
  }

  private async armar(db: Consultable, cuentaId: string, persona: PersonaConFicha): Promise<FichaIa> {
    const campos = await this.camposGuardados(db, cuentaId, persona);
    // Lo que el CRM ya sabe de la identidad (056 en el lead; la ficha del cliente) completa lo que la ficha no tiene.
    // El beneficiario no tiene columnas propias: todo lo suyo está en su ficha.
    const tabla = persona.tipo === 'lead' ? 'leads' : persona.tipo === 'cliente' ? 'clientes' : null;
    const id = tabla
      ? (await db.query<FilaIdentidad>(
          tabla === 'leads'
            ? // : también el servicio de interés que puso una asesora (CRM o panel de Chatwoot) o el recálculo.
              `SELECT l.nombres_cifrado, l.primer_apellido_cifrado, l.segundo_apellido_cifrado, l.tipo_documento, l.documento_cifrado,
                      l.fecha_nacimiento, p.nombre AS servicio
                 FROM leads l LEFT JOIN servicios p ON p.id = l.servicio_interes_id AND p.cuenta_id = l.cuenta_id AND p.activo AND NOT p.es_demo
                WHERE l.id = $1 AND l.cuenta_id = $2`
            : `SELECT nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento, documento_cifrado, fecha_nacimiento
                 FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`,
          [persona.id, cuentaId],
        )).rows[0]
      : undefined;
    const delCrm = (valor: string | null): CampoFichaVista | null => (valor ? { valor, fuente: 'crm', turnoId: null, chatwootMensajeId: null, actualizadoEn: null } : null);
    const abrir = (sobre: string | null) => (sobre ? this.cifrador.descifrar(sobre) : null);
    if (id) {
      const apellidos = [abrir(id.primer_apellido_cifrado), abrir(id.segundo_apellido_cifrado)].filter(Boolean).join(' ') || null;
      const respaldo: Record<string, CampoFichaVista | null> = {
        nombres: delCrm(abrir(id.nombres_cifrado)),
        apellidos: delCrm(apellidos),
        tipoDocumento: delCrm(id.tipo_documento),
        numeroDocumento: delCrm(abrir(id.documento_cifrado)),
        edad: delCrm(edadDe(id.fecha_nacimiento)),
        // lo que la asesora dejó en el lead cuenta como dato de la ficha. Sin esto, el agente volvía a
        // preguntar el servicio que ya estaba en el CRM (165 leads abiertos así en producción, medido).
        servicioInteres: delCrm(id.servicio ?? null),
      };
      for (const [campo, valor] of Object.entries(respaldo)) if (!campos[campo] && valor) campos[campo] = valor;
    }
    const datosAgendar = await this.datosAgendar(db, cuentaId);
    const valores = Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, v.valor]));
    const beneficiario = persona.tipo === 'beneficiario' ? await this.beneficiario(db, cuentaId, persona.id) : null;
    const faltan = faltanFicha(datosAgendar, valores, hoyBogota());
    return {
      persona,
      campos,
      faltan,
      datosAgendarVersion: (await leerDocumento(db, cuentaId, 'publicada')).version,
      ...(beneficiario ? { beneficiario } : {}),
    };
  }

  //*****************************************//
  //****  Beneficiario            ****//
  //*****************************************//

  /**
   * Crea el beneficiario (para quien es la cita) a partir de la conversación, o devuelve la que ya hay para esa
   * conversación, ese solicitante y esa relación. De quien escribe solo se guarda la relación; los datos de ella van
   * después en su ficha (`PATCH ficha` con `persona.tipo: 'beneficiario'`).
   */
  async crearBeneficiario(cuentaId: string, cuerpo: unknown, solicitudId: string = randomUUID()): Promise<RespuestaBeneficiarioIa> {
    const o = objeto(cuerpo);
    const detalles: { campo: string; mensaje: string }[] = [];
    let solicitante: PersonaFicha | null = null;
    try {
      solicitante = leerPersona(o.solicitante);
    } catch {
      detalles.push({ campo: 'solicitante', mensaje: '{ tipo: lead | cliente, id: uuid }: quien escribe.' });
    }
    const relacion = typeof o.relacion === 'string' ? o.relacion.trim().replace(/\s+/g, ' ') : '';
    const { min, max } = LIMITES_IA.relacionBeneficiario;
    if (relacion.length < min || relacion.length > max) detalles.push({ campo: 'relacion', mensaje: `Entre ${min} y ${max} caracteres («mamá», «hija», «amiga»).` });
    const conversacion = typeof o.chatwootConversacionId === 'number' ? String(o.chatwootConversacionId) : typeof o.chatwootConversacionId === 'string' ? o.chatwootConversacionId.trim() : '';
    if (!/^\d{1,40}$/.test(conversacion)) detalles.push({ campo: 'chatwootConversacionId', mensaje: 'El número de la conversación en Chatwoot.' });
    if (detalles.length || !solicitante) throw new ErrorValidacion('Revisa el beneficiario.', detalles);
    await this.exigirPersona(cuentaId, solicitante);
    const clave = relacion.toLocaleLowerCase('es');
    const insertada = await this.db.query<{ id: string }>(
      `INSERT INTO ia_beneficiarios (id, cuenta_id, solicitante_tipo, solicitante_id, relacion, relacion_clave, chatwoot_conversacion_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (cuenta_id, chatwoot_conversacion_id, solicitante_tipo, solicitante_id, relacion_clave) DO NOTHING
       RETURNING id`,
      [randomUUID(), cuentaId, solicitante.tipo, solicitante.id, relacion, clave, conversacion],
    );
    const nueva = !!insertada.rows[0];
    const id =
      insertada.rows[0]?.id ??
      (await this.db.query<{ id: string }>(
        `SELECT id FROM ia_beneficiarios WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND solicitante_tipo = $3 AND solicitante_id = $4 AND relacion_clave = $5`,
        [cuentaId, conversacion, solicitante.tipo, solicitante.id, clave],
      )).rows[0]!.id;
    if (nueva) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'beneficiario_ia_creada',
        recurso: 'beneficiario',
        recursoId: id,
        solicitudId,
        // Sin datos de nadie: quién escribe (su id) y la conversación. La relación tampoco se guarda aquí.
        despues: { solicitanteTipo: solicitante.tipo, solicitanteId: solicitante.id, chatwootConversacionId: conversacion },
      });
    }
    return { ...(await this.beneficiario(this.db, cuentaId, id))!, nueva };
  }

  /** Las beneficiarios de una conversación, de la más antigua a la más reciente. */
  async beneficiariosDeConversacion(cuentaId: string, conversacion: unknown): Promise<{ beneficiarios: BeneficiarioIa[] }> {
    const c = typeof conversacion === 'string' ? conversacion.trim() : '';
    if (!/^\d{1,40}$/.test(c)) throw new ErrorValidacion('Conversación inválida.', [{ campo: 'chatwootConversacionId', mensaje: 'El número de la conversación en Chatwoot.' }]);
    const filas = await this.db.query<FilaBeneficiario>(`${SQL_BENEFICIARIO} WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 ORDER BY creada_en, id`, [cuentaId, c]);
    return { beneficiarios: await Promise.all(filas.rows.map(f => this.vistaBeneficiario(this.db, cuentaId, f))) };
  }

  async beneficiario(db: Consultable, cuentaId: string, id: string): Promise<BeneficiarioIa | null> {
    const f = (await db.query<FilaBeneficiario>(`${SQL_BENEFICIARIO} WHERE cuenta_id = $1 AND id = $2`, [cuentaId, id])).rows[0];
    return f ? this.vistaBeneficiario(db, cuentaId, f) : null;
  }

  private async vistaBeneficiario(db: Consultable, cuentaId: string, f: FilaBeneficiario): Promise<BeneficiarioIa> {
    // El nombre de quien escribe: el que ya tiene el lead (con el que llegó) o el cliente.
    const fila =
      f.solicitante_tipo === 'lead'
        ? (await db.query<{ nombre: string | null }>(`SELECT nombre_cifrado AS nombre FROM leads WHERE id = $1 AND cuenta_id = $2`, [f.solicitante_id, cuentaId])).rows[0]
        : (await db.query<{ nombre: string | null }>(`SELECT nombres_cifrado AS nombre FROM clientes WHERE id = $1 AND cuenta_id = $2`, [f.solicitante_id, cuentaId])).rows[0];
    return {
      id: f.id,
      solicitante: { tipo: f.solicitante_tipo, id: f.solicitante_id, nombre: fila?.nombre ? this.cifrador.descifrar(fila.nombre) : null },
      relacion: f.relacion,
      chatwootConversacionId: f.chatwoot_conversacion_id,
      creadaEn: new Date(f.creada_en).toISOString(),
    };
  }

  /**
   * Un campo de la ficha en su columna del lead. («que no pise lo que una asesora ya editó a mano»): solo
   * si la columna está vacía o sigue con lo que la IA escribió antes (`deLaIa`, las filas de la ficha del agente): si una
   * persona del equipo la cambió, no se toca ('protegido'). El tipo y el número del documento van juntos (si una persona
   * cambió uno, no se toca ninguno). El servicio de interés se enlaza al catálogo (`servicio_interes_id`) solo con
   * un nombre que coincide exacto (sin tildes ni mayúsculas) con uno activo; si no, 'omitido'. La ciudad no tiene columna.
   */
  private async escribirEnLead(
    db: Consultable,
    cuentaId: string,
    leadId: string,
    campo: string,
    valor: string,
    deLaIa: Readonly<Record<string, { valor: string }>>,
  ): Promise<'escrito' | 'protegido' | 'omitido'> {
    const fila = (
      await db.query<{
        nombres_cifrado: string | null;
        primer_apellido_cifrado: string | null;
        segundo_apellido_cifrado: string | null;
        tipo_documento: string | null;
        documento_cifrado: string | null;
        fecha_nacimiento: Date | string | null;
        email_cifrado: string | null;
        direccion_cifrado: string | null;
        celular_contacto_cifrado: string | null;
        servicio: string | null;
      }>(
        `SELECT l.nombres_cifrado, l.primer_apellido_cifrado, l.segundo_apellido_cifrado, l.tipo_documento, l.documento_cifrado,
                l.fecha_nacimiento, l.email_cifrado, l.direccion_cifrado, l.celular_contacto_cifrado, p.nombre AS servicio
           FROM leads l LEFT JOIN servicios p ON p.id = l.servicio_interes_id AND p.cuenta_id = l.cuenta_id
          WHERE l.id = $1 AND l.cuenta_id = $2 FOR UPDATE OF l`,
        [leadId, cuentaId],
      )
    ).rows[0];
    if (!fila) return 'omitido';
    const abrir = (sobre: string | null) => (sobre ? this.cifrador.descifrar(sobre) : null);
    const fecha = (f: Date | string | null) => (f ? (typeof f === 'string' ? f.slice(0, 10) : f.toISOString().slice(0, 10)) : null);
    const comparable = (t: string | null | undefined) => (t ? nombreComparable(t) : null);
    /** ¿Se puede escribir? Vacía, o igual a lo que la IA había dejado en ese campo (nadie la cambió). */
    const libre = (actual: string | null, campoFicha: string) =>
      actual === null || actual === '' || (deLaIa[campoFicha] !== undefined && comparable(actual) === comparable(deLaIa[campoFicha]!.valor));
    const params = [leadId, cuentaId];
    switch (campo) {
      case 'nombres':
        if (!libre(abrir(fila.nombres_cifrado), 'nombres')) return 'protegido';
        await db.query(`UPDATE leads SET nombres_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, this.cifrador.cifrar(valor)]);
        return 'escrito';
      case 'apellidos': {
        const actual = [abrir(fila.primer_apellido_cifrado), abrir(fila.segundo_apellido_cifrado)].filter(Boolean).join(' ') || null;
        if (!libre(actual, 'apellidos')) return 'protegido';
        const [primero, segundo] = partirApellidos(valor);
        await db.query(`UPDATE leads SET primer_apellido_cifrado = $3, segundo_apellido_cifrado = $4 WHERE id = $1 AND cuenta_id = $2`, [
          ...params,
          this.cifrador.cifrar(primero),
          segundo ? this.cifrador.cifrar(segundo) : null,
        ]);
        return 'escrito';
      }
      case 'tipoDocumento':
      case 'numeroDocumento': {
        // La pareja: si una persona cambió el tipo o el número, ninguno de los dos se toca.
        if (!libre(fila.tipo_documento, 'tipoDocumento') || !libre(abrir(fila.documento_cifrado), 'numeroDocumento')) return 'protegido';
        if (campo === 'tipoDocumento') await db.query(`UPDATE leads SET tipo_documento = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, valor]);
        else await db.query(`UPDATE leads SET documento_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, this.cifrador.cifrar(valor)]);
        return 'escrito';
      }
      case 'fechaNacimiento':
        if (!libre(fecha(fila.fecha_nacimiento), 'fechaNacimiento')) return 'protegido';
        await db.query(`UPDATE leads SET fecha_nacimiento = $3::date WHERE id = $1 AND cuenta_id = $2`, [...params, valor]);
        return 'escrito';
      case 'correo':
        if (!libre(abrir(fila.email_cifrado), 'correo')) return 'protegido';
        await db.query(`UPDATE leads SET email_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, this.cifrador.cifrar(valor)]);
        return 'escrito';
      case 'direccion':
        if (!libre(abrir(fila.direccion_cifrado), 'direccion')) return 'protegido';
        await db.query(`UPDATE leads SET direccion_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, this.cifrador.cifrar(valor)]);
        return 'escrito';
      case 'celular':
        if (!libre(abrir(fila.celular_contacto_cifrado), 'celular')) return 'protegido';
        await db.query(`UPDATE leads SET celular_contacto_cifrado = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, this.cifrador.cifrar(valor)]);
        return 'escrito';
      case 'servicioInteres': {
        const delCatalogo = await this.servicioDelCatalogo(db, cuentaId, valor);
        if (!delCatalogo) return 'omitido';
        if (!libre(fila.servicio, 'servicioInteres')) return 'protegido';
        await db.query(`UPDATE leads SET servicio_interes_id = $3 WHERE id = $1 AND cuenta_id = $2`, [...params, delCatalogo]);
        return 'escrito';
      }
      default:
        return 'omitido';
    }
  }

  /** el id del único servicio activo (no de demostración) con ese nombre (sin tildes ni mayúsculas), o `null`. */
  private async servicioDelCatalogo(db: Consultable, cuentaId: string, nombre: string): Promise<string | null> {
    const filas = await db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo`, [cuentaId]);
    const buscado = nombreComparable(nombre);
    const iguales = filas.rows.filter(f => nombreComparable(f.nombre) === buscado);
    return iguales.length === 1 ? iguales[0]!.id : null;
  }

  async exigirPersona(cuentaId: string, persona: PersonaConFicha): Promise<void> {
    const tabla = { lead: 'leads', cliente: 'clientes', beneficiario: 'ia_beneficiarios' }[persona.tipo];
    const r = await this.db.query(`SELECT 1 FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
    if (!r.rowCount) {
      const mensaje = { lead: 'No encontramos ese lead.', cliente: 'No encontramos ese cliente.', beneficiario: 'No encontramos esa beneficiario.' };
      throw new ErrorNoEncontrado(mensaje[persona.tipo]);
    }
  }
}

/**
 * los apellidos en primer y segundo apellido, con las partículas pegadas al apellido que las lleva («de la Hoz
 * Pérez» → «de la Hoz», «Pérez»). Antes se partía en la primera palabra y «de» quedaba de primer apellido. Pura.
 */
export function partirApellidos(valor: string): [string, string | null] {
  const palabras = valor.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const particula = (p: string) => ['de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa', 'van', 'von', 'da', 'di'].includes(p.toLowerCase());
  let i = 0;
  while (i < palabras.length - 1 && particula(palabras[i]!)) i += 1;
  const primero = palabras.slice(0, i + 1).join(' ');
  const resto = palabras.slice(i + 1).join(' ');
  return [primero || valor.trim(), resto || null];
}

export function edadDe(fecha: Date | string | null): string | null {
  if (!fecha) return null;
  const nacimiento = typeof fecha === 'string' ? fecha.slice(0, 10) : fecha.toISOString().slice(0, 10);
  const hoy = hoyBogota();
  const [ah, mh, dh] = hoy.split('-').map(Number) as [number, number, number];
  const [an, mn, dn] = nacimiento.split('-').map(Number) as [number, number, number];
  let edad = ah - an;
  if (mh < mn || (mh === mn && dh < dn)) edad -= 1;
  return edad >= 0 && edad < 150 ? String(edad) : null;
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  return cuerpo as Record<string, unknown>;
}

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

export function leerPersona(valor: unknown): PersonaFicha;
export function leerPersona(valor: unknown, opciones: { beneficiario: true }): PersonaConFicha;
export function leerPersona(valor: unknown, opciones: { beneficiario?: boolean } = {}): PersonaConFicha {
  const o = valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
  const tipos: readonly string[] = opciones.beneficiario ? ['lead', 'cliente', 'beneficiario'] : ['lead', 'cliente'];
  if (typeof o.tipo !== 'string' || !tipos.includes(o.tipo) || typeof o.id !== 'string' || !UUID.test(o.id)) {
    throw new ErrorValidacion('Persona inválida.', [{ campo: 'persona', mensaje: `{ tipo: ${tipos.join(' | ')}, id: uuid }.` }]);
  }
  return { tipo: o.tipo as TipoPersonaFichaIa, id: o.id };
}

function idChatwoot(valor: unknown, campo: string): string | null {
  if (valor === undefined || valor === null || valor === '') return null;
  if ((typeof valor !== 'string' && typeof valor !== 'number') || String(valor).length > LIMITES_IA.chatwootId.max) {
    throw new ErrorValidacion('Identificador inválido.', [{ campo, mensaje: `Texto de hasta ${LIMITES_IA.chatwootId.max} caracteres.` }]);
  }
  return String(valor);
}

/** Un campo que se escribe en una ficha, ya leído. */
interface EntradaFicha {
  campo: string;
  valor: string | null;
  fuente: FuenteFichaIa;
  chatwootConversacionId: string | null;
  chatwootMensajeId: string | null;
  turnoId: string | null;
}

function leerEntrada(valor: unknown, i: number): EntradaFicha {
  const ruta = `campos[${i}]`;
  const o = valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : null;
  if (!o || typeof o.campo !== 'string' || !/^[a-z][a-zA-Z0-9]{0,59}$/.test(o.campo)) {
    throw new ErrorValidacion('Campo inválido.', [{ campo: `${ruta}.campo`, mensaje: 'El nombre del campo (camelCase).' }]);
  }
  if (o.valor !== null && typeof o.valor !== 'string' && typeof o.valor !== 'number') {
    throw new ErrorValidacion('Valor inválido.', [{ campo: `${ruta}.valor`, mensaje: 'Texto, número o null para borrarlo.' }]);
  }
  if (typeof o.fuente !== 'string' || !(FUENTES_FICHA_IA as readonly string[]).includes(o.fuente) || o.fuente === 'equipo') {
    throw new ErrorValidacion('Fuente inválida.', [{ campo: `${ruta}.fuente`, mensaje: 'cliente o agente.' }]);
  }
  const turnoId = o.turnoId === undefined || o.turnoId === null ? null : String(o.turnoId).slice(0, 60);
  return {
    campo: o.campo,
    valor: o.valor === null ? null : String(o.valor),
    fuente: o.fuente as FuenteFichaIa,
    chatwootConversacionId: idChatwoot(o.chatwootConversacionId, `${ruta}.chatwootConversacionId`),
    chatwootMensajeId: idChatwoot(o.chatwootMensajeId, `${ruta}.chatwootMensajeId`),
    turnoId,
  };
}
