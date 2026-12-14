/**
 * TRAZABILIDAD: la pestaña «Accesos» de Auditoría. Une el historial de accesos (`accesos`) y las acciones
 * delicadas (`auditoria` de `ACCIONES_DELICADAS`, con su `auditoria_contexto`), filtrable por fecha, tipo, persona, IP,
 * evento y origen. Solo lectura. Dirección y Administración ven todo; una persona del equipo con el rol AUDITORÍA, solo
 * lo de su cuenta (como la auditoría de siempre).
 */
import { inicioDiaEnZona } from '../../nucleo/zona';
import { Inject, Injectable } from '@nestjs/common';
import {
  ACCIONES_DELICADAS,
  EVENTOS_ACCESO,
  TOPE_ACCESOS,
  type ListaAccesosVista,
  type RegistroAccesoVista,
  type TipoEquipo,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

/** 400: un filtro mal escrito (como el rango de `GET /auditoria`). */
export class ErrorFiltroAccesos extends ErrorAplicacion {
  readonly codigo = 'validacion' as const;
  readonly estadoHttp = 400;
}

const UN_DIA_MS = 24 * 60 * 60 * 1000;

interface Fila {
  id: string;
  tipo: 'acceso' | 'accion';
  origen: 'crm' | 'chatwoot';
  evento: string;
  resultado: string | null;
  usuario_id: string | null;
  usuario_nombre: string | null;
  usuario_correo: string | null;
  chatwoot_usuario_id: number | null;
  chatwoot_nombre: string | null;
  ip: string | null;
  navegador: string | null;
  sistema: string | null;
  equipo: TipoEquipo | null;
  dispositivo: string | null;
  detalle: Record<string, unknown> | null;
  ocurrido_en: Date;
}

@Injectable()
export class CasosAccesos {
  constructor(@Inject(BaseDatos) private readonly db: BaseDatos) {}

  async listar(contexto: Contexto, consulta: Record<string, unknown>): Promise<ListaAccesosVista> {
    const cuentaId = contexto.actor.rol === 'user' ? exigirCuenta(contexto) : null;
    const desde = this.dia(consulta.desde, 'desde');
    const hasta = this.dia(consulta.hasta, 'hasta');
    if (desde && hasta && desde > hasta) {
      throw new ErrorFiltroAccesos('Revisa el rango de fechas.', [{ campo: 'desde', mensaje: 'La fecha «desde» no puede ser posterior a «hasta».' }]);
    }
    const inicio = desde ? inicioDiaEnZona(desde).toISOString() : null;
    const fin = hasta ? new Date(inicioDiaEnZona(hasta).getTime() + UN_DIA_MS).toISOString() : null;
    const tipo = this.texto(consulta.tipo, 10);
    if (tipo && tipo !== 'acceso' && tipo !== 'accion') {
      throw new ErrorFiltroAccesos('Revisa el tipo.', [{ campo: 'tipo', mensaje: 'Usa «acceso» o «accion».' }]);
    }
    const origen = this.texto(consulta.origen, 10);
    if (origen && origen !== 'crm' && origen !== 'chatwoot') {
      throw new ErrorFiltroAccesos('Revisa el origen.', [{ campo: 'origen', mensaje: 'Usa «crm» o «chatwoot».' }]);
    }
    const evento = this.texto(consulta.evento, 80);
    if (evento && !(EVENTOS_ACCESO as readonly string[]).includes(evento) && !ACCIONES_DELICADAS.includes(evento)) {
      throw new ErrorFiltroAccesos('Revisa el evento.', [{ campo: 'evento', mensaje: 'No es un acceso ni una acción delicada.' }]);
    }
    const persona = this.texto(consulta.persona, 120);
    const ip = this.texto(consulta.ip, 64);
    if (ip && !/^[0-9a-fA-F.:]+$/.test(ip)) throw new ErrorFiltroAccesos('Revisa la IP.', [{ campo: 'ip', mensaje: 'Solo números, puntos y dos puntos.' }]);

    const r = await this.db.query<Fila>(
      `WITH unidos AS (
         SELECT ac.id, 'acceso'::text AS tipo, ac.origen::text AS origen, ac.evento::text AS evento, ac.resultado::text AS resultado,
                ac.cuenta_id, ac.usuario_id, ac.usuario_nombre::text AS usuario_nombre, ac.usuario_correo::text AS usuario_correo,
                ac.chatwoot_usuario_id, ac.chatwoot_nombre::text AS chatwoot_nombre,
                ac.ip::text AS ip, ac.navegador::text AS navegador, ac.sistema::text AS sistema, ac.equipo::text AS equipo,
                ac.dispositivo::text AS dispositivo,
                CASE WHEN ac.sesion_ref IS NULL THEN ac.detalle
                     ELSE coalesce(ac.detalle, '{}'::jsonb) || jsonb_build_object('sesionChatwoot', ac.sesion_ref, 'rolChatwoot', ac.chatwoot_rol) END AS detalle,
                ac.ocurrido_en
           FROM accesos ac
          WHERE ($1::text IS NULL OR $1 = 'acceso')
            AND ($2::timestamptz IS NULL OR ac.ocurrido_en >= $2::timestamptz)
            AND ($3::timestamptz IS NULL OR ac.ocurrido_en < $3::timestamptz)
            -- Los refrescos (cada 15 min con el panel abierto) solo salen si se piden.
            AND (ac.evento <> 'refresco' OR $4::text = 'refresco')
         UNION ALL
         SELECT au.id, 'accion'::text, CASE WHEN cx.origen = 'chatwoot' OR au.despues ? 'chatwootUsuarioId' THEN 'chatwoot' ELSE 'crm' END,
                au.accion::text, NULL::text,
                au.cuenta_id, au.actor_id, u.nombre_completo::text, u.email::text,
                coalesce(cx.chatwoot_usuario_id,
                         CASE WHEN au.despues->>'chatwootUsuarioId' ~ '^[0-9]{1,9}$' THEN (au.despues->>'chatwootUsuarioId')::int END),
                cx.chatwoot_nombre::text,
                cx.ip::text, cx.navegador::text, cx.sistema::text, cx.equipo::text, cx.dispositivo::text,
                jsonb_strip_nulls(jsonb_build_object('recurso', au.recurso, 'recursoId', au.recurso_id, 'antes', au.antes, 'despues', au.despues,
                                                     'sesionChatwoot', cx.sesion_ref, 'rolChatwoot', cx.chatwoot_rol)),
                au.ocurrido_en
           FROM auditoria au
           LEFT JOIN auditoria_contexto cx ON cx.auditoria_id = au.id
           LEFT JOIN usuarios u ON u.id = au.actor_id
          WHERE ($1::text IS NULL OR $1 = 'accion')
            AND au.accion = ANY($5::text[])
            AND ($2::timestamptz IS NULL OR au.ocurrido_en >= $2::timestamptz)
            AND ($3::timestamptz IS NULL OR au.ocurrido_en < $3::timestamptz)
       )
       SELECT * FROM unidos
        WHERE ($6::uuid IS NULL OR cuenta_id = $6::uuid)
          AND ($4::text IS NULL OR evento = $4)
          AND ($7::text IS NULL OR origen = $7)
          AND ($8::text IS NULL OR ip LIKE $8 || '%')
          AND ($9::text IS NULL
               OR usuario_nombre ILIKE '%' || $9 || '%'
               OR usuario_correo ILIKE '%' || $9 || '%'
               OR chatwoot_nombre ILIKE '%' || $9 || '%'
               OR usuario_id::text = $9
               OR chatwoot_usuario_id::text = $9)
        ORDER BY ocurrido_en DESC
        LIMIT ${TOPE_ACCESOS}`,
      [tipo, inicio, fin, evento, [...ACCIONES_DELICADAS], cuentaId, origen, ip, persona],
    );
    return { items: r.rows.map((f) => this.vista(f)), tope: TOPE_ACCESOS };
  }

  private vista(f: Fila): RegistroAccesoVista {
    const deChatwoot = f.chatwoot_usuario_id !== null && f.usuario_id === null;
    return {
      id: f.id,
      tipo: f.tipo,
      origen: f.origen,
      evento: f.evento,
      resultado: f.resultado,
      persona: deChatwoot
        ? { tipo: 'chatwoot', id: String(f.chatwoot_usuario_id), nombre: f.chatwoot_nombre, correo: null }
        : f.usuario_id
          ? { tipo: 'crm', id: f.usuario_id, nombre: f.usuario_nombre, correo: f.usuario_correo }
          : { tipo: 'desconocida', id: null, nombre: null, correo: f.usuario_correo },
      equipo: {
        ip: f.ip,
        navegador: f.navegador,
        sistema: f.sistema,
        equipo: f.equipo ?? 'desconocido',
        dispositivo: f.dispositivo,
      },
      detalle: f.detalle,
      ocurridoEn: new Date(f.ocurrido_en).toISOString(),
    };
  }

  private texto(valor: unknown, max: number): string | null {
    if (typeof valor !== 'string') return null;
    const v = valor.trim();
    return v ? v.slice(0, max) : null;
  }

  private dia(valor: unknown, campo: 'desde' | 'hasta'): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || Number.isNaN(Date.parse(`${valor}T12:00:00Z`)) || new Date(`${valor}T12:00:00Z`).toISOString().slice(0, 10) !== valor) {
      throw new ErrorFiltroAccesos('Revisa el rango de fechas.', [{ campo, mensaje: `La fecha «${campo}» debe ser un día real con el formato AAAA-MM-DD.` }]);
    }
    return valor;
  }
}
