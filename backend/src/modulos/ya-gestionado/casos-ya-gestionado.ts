import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  ESTADOS_YA_GESTIONADO,
  INTERRUPTOR_EXCLUSION_YA_GESTIONADO,
  ORIGENES_YA_GESTIONADO,
  type CandidatoYaGestionado,
  type EstadoInterruptorYaGestionado,
  type EstadoYaGestionado,
  type EventoYaGestionado,
  type ExportacionRegistradaYaGestionado,
  type ExportacionYaGestionado,
  type MarcaYaGestionado,
  type OrigenYaGestionado,
  type TipoPersonaYaGestionado,
  type VistaYaGestionado,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Colas } from '../../nucleo/colas';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { normalizarTelefono } from '../crm/telefono-normalizado';
import { armarPagina, condicionCursor, decodificarCursor } from '../cursor';
import { exigirCuenta, limiteDe } from '../exigir';
import { primerNombre } from '../supervision/envio-campanas';
import {
  CRON_YA_GESTIONADO,
  ESQUEMA_EXPORTACION,
  IDS_EN_AUDITORIA,
  SQL_MARCAR_AUTOMATICOS,
  TOPE_POR_VUELTA,
  TRABAJO_YA_GESTIONADO,
  csvExportacion,
  estadoInterruptorYaGestionado,
  filasExportacion,
  leerJustificacion,
  nombreArchivo,
  sha256DelArchivo,
  type ContactoExportable,
} from './reglas-ya-gestionado';

/** Personas de la lista que salen en un archivo, como mucho. La lista del negocio es de cientos. */
export const TOPE_EXPORTACION = 50_000;
/** Exportaciones que se muestran en la lista (las más recientes). */
const EXPORTACIONES_A_LA_VISTA = 5;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIPOS: readonly TipoPersonaYaGestionado[] = ['lead', 'cliente'];

type Consultable = Pick<BaseDatos, 'query'>;

interface FilaMarca {
  id: string;
  lead_id: string | null;
  cliente_id: string | null;
  origen: OrigenYaGestionado;
  evento: EventoYaGestionado;
  evento_en: Date | string;
  estado: EstadoYaGestionado;
  justificacion: string | null;
  creado_en: Date | string;
  revertida_en: Date | string | null;
  justificacion_reversion: string | null;
  nombre_cifrado: string | null;
  marcada_por_nombre: string | null;
  revertida_por_nombre: string | null;
}

/** Las columnas de una marca para la vista: el nombre (cifrado) de la persona y el de quién marcó o revirtió. */
const SELECT_MARCA = `
  SELECT m.id, m.lead_id, m.cliente_id, m.origen, m.evento, m.evento_en, m.estado, m.justificacion, m.creado_en,
         m.revertida_en, m.justificacion_reversion,
         coalesce(l.nombre_cifrado, p.nombres_cifrado) AS nombre_cifrado,
         uc.nombre_completo AS marcada_por_nombre, ur.nombre_completo AS revertida_por_nombre
    FROM exclusion_ya_gestionado m
    LEFT JOIN leads l ON l.id = m.lead_id
    LEFT JOIN clientes p ON p.id = m.cliente_id
    LEFT JOIN usuarios uc ON uc.id = m.creado_por
    LEFT JOIN usuarios ur ON ur.id = m.revertida_por`;

export interface ResultadoMarcado {
  estado: EstadoInterruptorYaGestionado | 'hecha';
  marcadas: number;
}

export interface ResultadoVuelta extends ResultadoMarcado {
  cuentas: number;
  fallidas: number;
}

/**
 * E-P3X ·: lista de exclusión «ya gestionado».
 *
 * - **Marcado automático** (`marcarAutomaticos`, trabajo programado en el
 *   worker cada 5 min): entra cada lead con primera respuesta de una persona
 *   del equipo, con la fecha de ese evento. Idempotente. Solo con
 *   `CRM_EXCLUSION_YA_GESTIONADO` encendido; la regla y por qué ese evento,
 *   en `reglas-ya-gestionado.ts`.
 * - **Marca a mano y reversión** con justificación (5–300) y auditoría con el
 *   antes y el después. Funcionan con el interruptor apagado.
 * - **Exportación** en CSV solo con hashes (SHA-256 del teléfono E.164 y del
 *   correo normalizados), registrada (046, `exclusion_exportaciones`) y
 *   auditada; la respuesta trae el SHA-256 del archivo. Funciona con el
 *   interruptor apagado.
 * - **Uso en P5**: `calcularExclusiones` (supervision/campanas-exclusiones.ts)
 *   deja fuera a quien esté vigente, con el motivo `yaGestionado`.
 */
@Injectable()
export class CasosYaGestionado {
  private readonly log = new Logger('ExclusionYaGestionado');

  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'descifrar' | 'abrir'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  //****  Lista  ****//

  async listar(contexto: Contexto, consulta: Record<string, unknown> = {}, entorno: NodeJS.ProcessEnv = process.env): Promise<VistaYaGestionado> {
    const cuentaId = exigirCuenta(contexto);
    const estado = opcion(consulta.estado, ESTADOS_YA_GESTIONADO, 'estado');
    const origen = opcion(consulta.origen, ORIGENES_YA_GESTIONADO, 'origen');
    const tipo = opcion(consulta.tipo, TIPOS, 'tipo');
    const limite = limiteDe(consulta.limite);
    const cursor = decodificarCursor(consulta.cursor);

    const parametros: unknown[] = [cuentaId, estado, origen, tipo];
    const corte = condicionCursor(cursor, parametros.length, 'm');
    const filas = await this.db.query<FilaMarca>(
      `${SELECT_MARCA}
       WHERE m.cuenta_id = $1
         AND ($2::varchar IS NULL OR m.estado = $2)
         AND ($3::varchar IS NULL OR m.origen = $3)
         AND ($4::varchar IS NULL OR ($4 = 'lead' AND m.lead_id IS NOT NULL) OR ($4 = 'cliente' AND m.cliente_id IS NOT NULL))
         ${corte.sql}
       ORDER BY m.creado_en DESC, m.id DESC
       LIMIT ${limite + 1}`,
      [...parametros, ...corte.parametros],
    );
    const { pagina, siguienteCursor } = armarPagina(filas.rows, limite);

    const conteo = await this.db.query<{ vigentes: string; revertidas: string }>(
      `SELECT count(*) FILTER (WHERE estado = 'vigente')::text AS vigentes, count(*) FILTER (WHERE estado = 'revertida')::text AS revertidas
         FROM exclusion_ya_gestionado WHERE cuenta_id = $1`,
      [cuentaId],
    );
    const exportaciones = await this.db.query<{
      id: string; filas: number; omitidas: number; sha256: string; exportado_en: Date | string; por: string | null;
    }>(
      `SELECT e.id, e.filas, e.omitidas, e.sha256, e.exportado_en, u.nombre_completo AS por
         FROM exclusion_exportaciones e LEFT JOIN usuarios u ON u.id = e.exportado_por
        WHERE e.cuenta_id = $1 ORDER BY e.exportado_en DESC, e.id DESC LIMIT ${EXPORTACIONES_A_LA_VISTA}`,
      [cuentaId],
    );

    return {
      interruptor: estadoInterruptorYaGestionado(entorno),
      variable: INTERRUPTOR_EXCLUSION_YA_GESTIONADO,
      vigentes: Number(conteo.rows[0]?.vigentes ?? 0),
      revertidas: Number(conteo.rows[0]?.revertidas ?? 0),
      items: pagina.map(fila => this.vista(fila)),
      siguienteCursor,
      exportaciones: exportaciones.rows.map(
        (fila): ExportacionRegistradaYaGestionado => ({
          id: fila.id,
          lista: 'ya_gestionado',
          filas: Number(fila.filas),
          omitidas: Number(fila.omitidas),
          sha256: fila.sha256,
          por: fila.por,
          en: iso(fila.exportado_en),
        }),
      ),
    };
  }

  /**
   * Leads y clientes de la cuenta con ese teléfono, para marcar a mano. Se
   * busca por el sello del teléfono normalizado (`telefono_hash`, como la
   * búsqueda de clientes): el teléfono no se guarda ni se devuelve.
   */
  async candidatos(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<{ items: CandidatoYaGestionado[] }> {
    const cuentaId = exigirCuenta(contexto);
    const texto = typeof consulta.telefono === 'string' ? consulta.telefono : '';
    const e164 = normalizarTelefono(texto);
    if (!e164) throw new ErrorValidacion('Escribe un teléfono válido.', [{ campo: 'telefono', mensaje: 'Un celular o un número con su indicativo.' }]);
    const sello = this.sellador.hash(e164);
    const filas = await this.db.query<{ tipo: TipoPersonaYaGestionado; id: string; nombre_cifrado: string | null; vigente: boolean }>(
      `SELECT 'lead' AS tipo, l.id, l.nombre_cifrado,
              EXISTS (SELECT 1 FROM exclusion_ya_gestionado m WHERE m.cuenta_id = l.cuenta_id AND m.lead_id = l.id AND m.estado = 'vigente') AS vigente
         FROM leads l WHERE l.cuenta_id = $1 AND l.telefono_hash = $2
       UNION ALL
       SELECT 'cliente' AS tipo, p.id, p.nombres_cifrado,
              EXISTS (SELECT 1 FROM exclusion_ya_gestionado m WHERE m.cuenta_id = p.cuenta_id AND m.cliente_id = p.id AND m.estado = 'vigente') AS vigente
         FROM clientes p WHERE p.cuenta_id = $1 AND p.telefono_hash = $2
       ORDER BY 1 DESC, 2`,
      [cuentaId, sello],
    );
    return { items: filas.rows.map(fila => ({ tipo: fila.tipo, id: fila.id, nombre: this.nombre(fila.nombre_cifrado), vigente: fila.vigente })) };
  }

  //****  Marca a mano y reversión  ****//

  /** Incluye a mano a un lead o a un cliente, con justificación. Si ya está vigente: 409, sin duplicar. */
  async marcar(contexto: Contexto, cuerpo: unknown): Promise<MarcaYaGestionado> {
    const cuentaId = exigirCuenta(contexto);
    const datos = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const detalles: { campo: string; mensaje: string }[] = [];
    const tipo = TIPOS.includes(datos.tipo as TipoPersonaYaGestionado) ? (datos.tipo as TipoPersonaYaGestionado) : null;
    if (!tipo) detalles.push({ campo: 'tipo', mensaje: 'lead o cliente.' });
    const personaId = typeof datos.id === 'string' && ES_UUID.test(datos.id) ? datos.id.toLowerCase() : null;
    if (!personaId) detalles.push({ campo: 'id', mensaje: 'El id del lead o del cliente.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa a quién marcas.', detalles);
    const justificacion = leerJustificacion(cuerpo, 'marcar');

    const tabla = tipo === 'lead' ? 'leads' : 'clientes';
    const existe = await this.db.query(`SELECT 1 FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`, [personaId, cuentaId]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado(tipo === 'lead' ? 'No encontramos ese lead.' : 'No encontramos ese cliente.');

    const id = randomUUID();
    const insertada = await this.db.query<{ id: string; evento_en: Date | string }>(
      `INSERT INTO exclusion_ya_gestionado (id, cuenta_id, lead_id, cliente_id, origen, evento, evento_en, estado, justificacion, creado_por)
       VALUES ($1, $2, $3, $4, 'manual', 'marca_manual', now(), 'vigente', $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING id, evento_en`,
      [id, cuentaId, tipo === 'lead' ? personaId : null, tipo === 'cliente' ? personaId : null, justificacion, contexto.actor.id],
    );
    if (insertada.rows.length === 0) throw new ErrorConflicto('Esa persona ya está en la lista «ya gestionado».');

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'exclusion_ya_gestionado_marcada',
      recurso: 'exclusion_ya_gestionado',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: null },
      despues: { estado: 'vigente', origen: 'manual', tipo, personaId, eventoEn: iso(insertada.rows[0]!.evento_en), justificacion },
    });
    return this.leer(cuentaId, id);
  }

  /** Saca a alguien de la lista, con justificación. La inclusión queda `revertida` (nunca se borra). */
  async revertir(contexto: Contexto, id: string, cuerpo: unknown): Promise<MarcaYaGestionado> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa inclusión en la lista.');
    const justificacion = leerJustificacion(cuerpo, 'revertir');
    const antes = await this.db.query<FilaMarca>(`${SELECT_MARCA} WHERE m.id = $1 AND m.cuenta_id = $2`, [id, cuentaId]);
    const fila = antes.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa inclusión en la lista.');
    if (fila.estado !== 'vigente') throw new ErrorReglaNegocio('Esa persona ya salió de la lista.');
    const cambio = await this.db.query(
      `UPDATE exclusion_ya_gestionado
          SET estado = 'revertida', revertida_en = now(), revertida_por = $3, justificacion_reversion = $4
        WHERE id = $1 AND cuenta_id = $2 AND estado = 'vigente'`,
      [id, cuentaId, contexto.actor.id, justificacion],
    );
    // Otra persona la revirtió entre la lectura y la escritura: no se pisa su justificación.
    if ((cambio.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Esa persona ya salió de la lista.');

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'exclusion_ya_gestionado_revertida',
      recurso: 'exclusion_ya_gestionado',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: {
        estado: 'vigente',
        origen: fila.origen,
        evento: fila.evento,
        eventoEn: iso(fila.evento_en),
        tipo: fila.lead_id ? 'lead' : 'cliente',
        personaId: fila.lead_id ?? fila.cliente_id,
        justificacion: fila.justificacion,
      },
      despues: { estado: 'revertida', justificacion },
    });
    return this.leer(cuentaId, id);
  }

  //****  Exportación  ****//

  /**
   * El archivo con los hashes de las personas vigentes, registrado y
   * auditado. El archivo solo sale si quedó registrado: si falla el registro
   * o la auditoría, la respuesta es un error y no lleva el archivo.
   */
  async exportar(contexto: Contexto, entorno: NodeJS.ProcessEnv = process.env): Promise<ExportacionYaGestionado> {
    const cuentaId = exigirCuenta(contexto);
    const generadoEn = new Date();
    const vigentes = await this.db.query<{ telefono_cifrado: string | null; email_cifrado: string | null; es_demo: boolean }>(
      `SELECT coalesce(l.telefono_cifrado, p.telefono_cifrado) AS telefono_cifrado,
              p.email_cifrado,
              coalesce(l.es_demo, p.es_demo, false) AS es_demo
         FROM exclusion_ya_gestionado m
         LEFT JOIN leads l ON l.id = m.lead_id
         LEFT JOIN clientes p ON p.id = m.cliente_id
        WHERE m.cuenta_id = $1 AND m.estado = 'vigente'
        ORDER BY m.creado_en, m.id
        LIMIT ${TOPE_EXPORTACION + 1}`,
      [cuentaId],
    );
    const avisos: string[] = [];
    let filasLeidas = vigentes.rows;
    if (filasLeidas.length > TOPE_EXPORTACION) {
      filasLeidas = filasLeidas.slice(0, TOPE_EXPORTACION);
      avisos.push(`Tope de ${TOPE_EXPORTACION.toLocaleString('es-CO')} personas por archivo: las más recientes no salen en este.`);
    }
    const demo = filasLeidas.filter(f => f.es_demo).length;
    const contactos: ContactoExportable[] = filasLeidas
      .filter(f => !f.es_demo)
      .map(f => ({ telefono: this.leerCifrado(f.telefono_cifrado), correo: this.leerCifrado(f.email_cifrado) }));
    const { filas, sinIdentificador, repetidas } = filasExportacion(contactos);
    const contenido = csvExportacion(filas);
    const sha256 = sha256DelArchivo(contenido);
    const bytes = Buffer.byteLength(contenido, 'utf8');
    const omitidas = sinIdentificador + demo;

    if (sinIdentificador > 0) avisos.push(`${sinIdentificador} de la lista no tienen teléfono ni correo que se pueda normalizar: no salen.`);
    if (demo > 0) avisos.push(`${demo} de la lista son de demostración (su teléfono no existe): no salen.`);
    if (repetidas > 0) avisos.push(`${repetidas} tenían el mismo teléfono y correo que otra fila: salen una sola vez.`);
    if (estadoInterruptorYaGestionado(entorno) !== 'encendido') {
      avisos.push('El marcado automático está apagado: la lista no recoge sola a los contactos que atiende el equipo.');
    }

    const exportacionId = randomUUID();
    await this.db.query(
      `INSERT INTO exclusion_exportaciones (id, cuenta_id, lista, formato, filas, omitidas, bytes, sha256, exportado_por, exportado_en)
       VALUES ($1, $2, 'ya_gestionado', 'csv', $3, $4, $5, $6, $7, $8)`,
      [exportacionId, cuentaId, filas.length, omitidas, bytes, sha256, contexto.actor.id, generadoEn.toISOString()],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'exclusion_exportada',
      recurso: 'exclusion_exportaciones',
      recursoId: exportacionId,
      solicitudId: contexto.solicitudId,
      despues: { lista: 'ya_gestionado', formato: 'csv', filas: filas.length, omitidas, repetidas, bytes, sha256 },
    });

    return {
      exportacionId,
      lista: 'ya_gestionado',
      nombre: nombreArchivo(generadoEn),
      tipoContenido: 'text/csv; charset=utf-8',
      contenido,
      sha256,
      bytes,
      filas: filas.length,
      omitidas,
      avisos,
      esquema: [...ESQUEMA_EXPORTACION],
      generadoEn: generadoEn.toISOString(),
    };
  }

  //****  Marcado automático  ****//

  /**
   * Una pasada del marcado automático en una cuenta. Apagado: no toca nada.
   * Idempotente: lo que ya entró no vuelve a entrar (ver `SQL_MARCAR_AUTOMATICOS`).
   * Una sola entrada de auditoría por pasada que marcó algo, con los ids.
   */
  async marcarAutomaticos(cuentaId: string, entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoMarcado> {
    const estado = estadoInterruptorYaGestionado(entorno);
    if (estado !== 'encendido') return { estado, marcadas: 0 };
    const marcadas = await this.db.query<{ lead_id: string }>(SQL_MARCAR_AUTOMATICOS, [cuentaId, TOPE_POR_VUELTA]);
    const ids = marcadas.rows.map(fila => fila.lead_id);
    if (ids.length > 0) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'exclusion_ya_gestionado_automatica',
        recurso: 'exclusion_ya_gestionado',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: {
          origen: 'automatico',
          evento: 'primera_respuesta',
          marcadas: ids.length,
          leads: ids.slice(0, IDS_EN_AUDITORIA),
          idsRecortados: ids.length > IDS_EN_AUDITORIA,
        },
      });
    }
    return { estado: 'hecha', marcadas: ids.length };
  }

  /** La vuelta del trabajo programado: todas las cuentas no archivadas. Nunca lanza: una cuenta que falla se cuenta y se registra. */
  async vuelta(entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoVuelta> {
    const estado = estadoInterruptorYaGestionado(entorno);
    if (estado !== 'encendido') return { estado, marcadas: 0, cuentas: 0, fallidas: 0 };
    const resultado: ResultadoVuelta = { estado: 'hecha', marcadas: 0, cuentas: 0, fallidas: 0 };
    let cuentas: string[];
    try {
      cuentas = (await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado <> 'archivada' ORDER BY id`)).rows.map(f => f.id);
    } catch (error) {
      this.log.error(`No se pudieron leer las cuentas: ${(error as Error).message}`);
      return { ...resultado, fallidas: 1 };
    }
    for (const cuentaId of cuentas) {
      try {
        const parcial = await this.marcarAutomaticos(cuentaId, entorno);
        resultado.marcadas += parcial.marcadas;
        resultado.cuentas += 1;
      } catch (error) {
        resultado.fallidas += 1;
        this.log.error(`Marcado automático de la cuenta ${cuentaId} falló: ${(error as Error).message}`);
      }
    }
    if (resultado.marcadas > 0) this.log.log(`${resultado.marcadas} contactos entraron en la lista «ya gestionado».`);
    return resultado;
  }

  //****  Apoyo  ****//

  private async leer(cuentaId: string, id: string): Promise<MarcaYaGestionado> {
    const fila = (await this.db.query<FilaMarca>(`${SELECT_MARCA} WHERE m.id = $1 AND m.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa inclusión en la lista.');
    return this.vista(fila);
  }

  private vista(fila: FilaMarca): MarcaYaGestionado {
    return {
      id: fila.id,
      tipo: fila.lead_id ? 'lead' : 'cliente',
      personaId: (fila.lead_id ?? fila.cliente_id)!,
      nombre: this.nombre(fila.nombre_cifrado),
      origen: fila.origen,
      evento: fila.evento,
      eventoEn: iso(fila.evento_en),
      estado: fila.estado,
      justificacion: fila.justificacion,
      marcadaPor: fila.marcada_por_nombre,
      marcadaEn: iso(fila.creado_en),
      revertida: fila.revertida_en
        ? { en: iso(fila.revertida_en), por: fila.revertida_por_nombre, justificacion: fila.justificacion_reversion ?? '' }
        : null,
    };
  }

  /** Solo el primer nombre; si no se puede descifrar, ninguno (la lista sigue sirviendo). */
  private nombre(cifrado: string | null): string | null {
    if (!cifrado) return null;
    try {
      return primerNombre(this.cifrador.descifrar(cifrado));
    } catch {
      return null;
    }
  }

  /** Un dato cifrado en claro, o null si no hay o no se puede descifrar (esa fila sale sin ese hash). */
  private leerCifrado(cifrado: string | null): string | null {
    if (!cifrado) return null;
    try {
      return this.cifrador.abrir(cifrado);
    } catch {
      return null;
    }
  }
}

/**
 * Registra el marcado automático en las colas (`scheduled`, cada 5 min). El
 * manejador se registra siempre y mira el interruptor en cada vuelta; la
 * programación, solo con el interruptor encendido (si quedó programada de
 * antes y se apaga, la vuelta no hace nada).
 */
export function registrarTrabajoYaGestionado(
  colas: Pick<Colas, 'registrar' | 'programar'>,
  casos: Pick<CasosYaGestionado, 'vuelta'>,
  log: Pick<Logger, 'log' | 'warn'>,
  entorno: NodeJS.ProcessEnv = process.env,
): void {
  colas.registrar(TRABAJO_YA_GESTIONADO, () => casos.vuelta());
  const estado = estadoInterruptorYaGestionado(entorno);
  if (estado === 'desconocido') log.warn(`${INTERRUPTOR_EXCLUSION_YA_GESTIONADO} solo admite «encendido» o «apagado»: queda apagado.`);
  if (estado !== 'encendido') return;
  colas
    .programar('scheduled', TRABAJO_YA_GESTIONADO, CRON_YA_GESTIONADO)
    .catch(error => log.warn(`No se pudo programar ${TRABAJO_YA_GESTIONADO}: ${(error as Error).message}`));
  log.log(`${INTERRUPTOR_EXCLUSION_YA_GESTIONADO}=encendido: marcado automático «ya gestionado» (${CRON_YA_GESTIONADO}) y exclusión en las campañas.`);
}

/** El trabajo programado, como proveedor: se registra al arrancar (Colas ya está lista). */
@Injectable()
export class TrabajoYaGestionado implements OnModuleInit {
  private readonly log = new Logger('ExclusionYaGestionado');

  constructor(
    @Inject(Colas) private readonly colas: Pick<Colas, 'registrar' | 'programar'>,
    @Inject(CasosYaGestionado) private readonly casos: CasosYaGestionado,
  ) {}

  onModuleInit(): void {
    registrarTrabajoYaGestionado(this.colas, this.casos, this.log);
  }
}

function opcion<T extends string>(valor: unknown, validas: readonly T[], campo: string): T | null {
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor === 'string' && (validas as readonly string[]).includes(valor)) return valor as T;
  throw new ErrorValidacion('Revisa el filtro.', [{ campo, mensaje: `Usa: ${validas.join(', ')}.` }]);
}

function iso(fecha: Date | string): string {
  return new Date(fecha).toISOString();
}
