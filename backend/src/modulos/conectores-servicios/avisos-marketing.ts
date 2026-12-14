import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AvisoMarketingParaServidor } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { objeto } from './casos-conectores';

/** Intentos de envío antes de dar el correo por fallido (el monitoreo intenta una vez por sondeo, cada 5 minutos). */
export const MAX_INTENTOS_AVISO_MARKETING = 12;
/** Correos que entrega la ruta interna en cada sondeo. */
const POR_SONDEO = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export type AlcanceApagadoMeta = { alcance: 'cuenta' } | { alcance: 'linea'; linea: string };

/** Lo que vuelve a quien apagó: el id del correo en cola y a cuántos les llegará (0: no hay lista). */
export interface AvisoMarketingEncolado {
  id: string;
  destinatarios: number;
}

const FECHA_BOGOTA = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, dateStyle: 'long', timeStyle: 'short' });

/**
 * El correo a marketing cuando alguien apaga el envío a Meta (168).
 *
 * Al apagar (la Cuenta o una línea), quien apaga escribe el motivo y aquí queda un correo en cola
 * (`avisos_marketing_envios`) con la lista de «Avisos de marketing» de ese momento. El CRM no tiene servidor de correo:
 * el monitoreo del servidor, que ya manda los avisos de la plataforma, toma la cola cada 5 minutos por la ruta interna del
 * respaldo, lo envía con su servidor de correo y devuelve el resultado. Si no sale, se reintenta en el sondeo siguiente,
 * hasta `MAX_INTENTOS_AVISO_MARKETING`. Sin lista de marketing, el correo queda como «sin destinatarios» y no entra en
 * la cola; el apagado se hace igual (apagar nunca se bloquea).
 *
 * El motivo y el correo quedan en la auditoría: el del apagado (con el motivo y el id del correo) y el del resultado
 * (`aviso_marketing_enviado` o `aviso_marketing_fallido`, sin los correos: cuántos).
 */
@Injectable()
export class AvisosMarketing {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  /** Deja en cola el correo de un apagado. El motivo ya viene validado (`leerMotivoApagarMeta`). */
  async apagadoMeta(contexto: Contexto, cuentaId: string, alcance: AlcanceApagadoMeta, motivo: string): Promise<AvisoMarketingEncolado> {
    const lista = await this.db.query<{ destinatarios: string[] | null }>(`SELECT destinatarios FROM avisos_marketing WHERE id = 1`);
    const destinatarios = Array.isArray(lista.rows[0]?.destinatarios) ? lista.rows[0]!.destinatarios! : [];
    const quien = await this.db.query<{ nombre_completo: string | null }>(`SELECT nombre_completo FROM usuarios WHERE id = $1`, [contexto.actor.id]);
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO avisos_marketing_envios (id, cuenta_id, creado_por, alcance, linea, motivo, quien, destinatarios, estado)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)`,
      [
        id,
        cuentaId,
        contexto.actor.id,
        alcance.alcance,
        alcance.alcance === 'linea' ? alcance.linea : null,
        motivo,
        quien.rows[0]?.nombre_completo ?? null,
        destinatarios,
        destinatarios.length > 0 ? 'pendiente' : 'sin_destinatarios',
      ],
    );
    return { id, destinatarios: destinatarios.length };
  }

  /** Para el monitoreo del servidor: los correos pendientes, del más viejo al más nuevo, ya redactados. */
  async pendientes(): Promise<{ avisos: AvisoMarketingParaServidor[] }> {
    const r = await this.db.query<FilaEnvio>(
      `SELECT id, creado_en, alcance, linea, motivo, quien, destinatarios, correo FROM avisos_marketing_envios
        WHERE estado = 'pendiente' ORDER BY creado_en LIMIT ${POR_SONDEO}`,
    );
    return { avisos: r.rows.map(redactar) };
  }

  /** El resultado del envío (`{ enviado, error? }`). Un correo que ya no está pendiente no cambia (404). */
  async resultado(id: string, cuerpo: unknown): Promise<{ estado: string; intentos: number }> {
    if (!UUID.test(id)) throw new ErrorNoEncontrado('No existe.');
    const o = objeto(cuerpo);
    if (typeof o['enviado'] !== 'boolean') throw new ErrorValidacion('Falta el resultado.', [{ campo: 'enviado', mensaje: 'Debe ser sí o no.' }]);
    const enviado = o['enviado'];
    // Solo el tipo de error (lo que da el script: «SMTPAuthenticationError», «timeout»…), nunca un texto con datos.
    const error = enviado ? null : String(o['error'] ?? 'desconocido').replace(/[^A-Za-z0-9_.:-]/gu, '').slice(0, 80) || 'desconocido';
    const r = await this.db.query<{ cuenta_id: string; estado: string; intentos: number; destinatarios: string[] }>(
      `UPDATE avisos_marketing_envios
          SET intentos = intentos + 1,
              ultimo_error = $2,
              enviado_en = CASE WHEN $3::boolean THEN now() ELSE NULL END,
              estado = CASE WHEN $3::boolean THEN 'enviado' WHEN intentos + 1 >= $4::int THEN 'fallido' ELSE 'pendiente' END
        WHERE id = $1 AND estado = 'pendiente'
        RETURNING cuenta_id, estado, intentos, destinatarios`,
      [id, error, enviado, MAX_INTENTOS_AVISO_MARKETING],
    );
    const fila = r.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No existe o ya no está pendiente.');
    if (fila.estado !== 'pendiente') {
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id,
        actorId: null,
        accion: fila.estado === 'enviado' ? 'aviso_marketing_enviado' : 'aviso_marketing_fallido',
        recurso: 'aviso_marketing',
        recursoId: id,
        solicitudId: randomUUID(),
        antes: null,
        despues: { estado: fila.estado, intentos: fila.intentos, destinatarios: (fila.destinatarios ?? []).length, error },
      });
    }
    return { estado: fila.estado, intentos: fila.intentos };
  }
}

interface FilaEnvio {
  id: string;
  creado_en: Date | string;
  alcance: 'cuenta' | 'linea' | 'reporte';
  linea: string | null;
  motivo: string | null;
  quien: string | null;
  destinatarios: string[];
  /** 182: solo en `reporte`, el correo ya redactado («Agendadas hoy» por correo). */
  correo?: Omit<AvisoMarketingParaServidor, 'id' | 'destinatarios'> | null;
}

/**
 * El correo en palabras de marketing: qué se apagó, quién, cuándo y por qué, y qué significa. Un `reporte` (182) ya viene
 * redactado por quien lo encoló.
 */
export function redactar(f: FilaEnvio): AvisoMarketingParaServidor {
  if (f.alcance === 'reporte' && f.correo) {
    return { ...f.correo, id: f.id, destinatarios: Array.isArray(f.destinatarios) ? f.destinatarios : [] };
  }
  const cuenta = f.alcance === 'cuenta';
  const linea = f.linea ?? 'sin nombre';
  const cuando = FECHA_BOGOTA.format(f.creado_en instanceof Date ? f.creado_en : new Date(f.creado_en));
  return {
    id: f.id,
    asunto: cuenta ? 'Se apagó el envío de conversiones a Meta' : `Se apagó el envío a Meta de la línea «${linea}»`,
    titulo: cuenta ? 'Se apagó el envío de conversiones a Meta' : 'Una línea dejó de enviar conversiones a Meta',
    filas: [
      ['Qué se apagó', cuenta ? 'El envío de toda la cuenta: ninguna línea envía citas a Meta.' : `La línea «${linea}»: sus citas ya no se envían a Meta.`],
      ['Quién', f.quien ?? 'Una persona del equipo'],
      ['Cuándo', cuando],
      ['Motivo', f.motivo ?? ''],
    ],
    nota: cuenta
      ? 'Mientras siga apagado, Meta no recibe las citas agendadas y los anuncios no aprenden de ellas. Se vuelve a encender en el CRM, en Dirección › Conexiones › Envío a Meta.'
      : 'Mientras siga apagada, Meta no recibe las citas agendadas de esa línea. Se vuelve a encender en el CRM, en Conexiones › WhatsApp, en esa línea.',
    destinatarios: Array.isArray(f.destinatarios) ? f.destinatarios : [],
  };
}
