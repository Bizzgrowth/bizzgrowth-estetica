import { desfaseZonaMs } from '../../nucleo/zona';
import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Logger, Optional, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import {
  AJUSTES_ALERTA_TURNO_INICIALES,
  LIMITES_ALERTA_TURNO,
  MOTIVOS_ALERTA_TURNO,
  erroresCambioAjustesAlertaTurno,
  erroresFranjaAlertaTurno,
  franjaDeTurno,
  motivoAlertaDeAgente,
  textoAlertaTurno,
  type AjustesAlertaTurno,
  type EnvioAlertaTurno,
  type FranjaAlertaTurno,
  type MotivoAlertaTurno,
  type PeticionAlertaTurno,
  type RespuestaAlertaTurno,
  type VistaAlertasTurno,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { PROVEEDOR_MENSAJERIA, type ProveedorMensajeria } from '../../integraciones/puertos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico } from '../../nucleo/decoradores';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { NotasPrivadasChatwoot } from '../vigilancia-traspasos/notas-privadas';
import { exigirCuenta } from '../exigir';
import { bandejaDePlantilla } from '../plantillas-whatsapp/bandeja-de-plantilla';

export const RELOJ_PREVISIBLES = Symbol('RELOJ_PREVISIBLES');
export type RelojPrevisibles = () => Date;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERSONA_DE_LA_NEGOCIO = `u.cuenta_id = $1 AND u.rol = 'user' AND u.tipo = 'humano' AND u.estado = 'activo' AND NOT u.es_demo`;

/** Día de la semana (0 = domingo) y minutos desde la medianoche, en hora del negocio. */
export function relojBogota(ahora: Date): { dia: number; minutos: number } {
  const b = new Date(ahora.getTime() + desfaseZonaMs(ahora));
  return { dia: b.getUTCDay(), minutos: b.getUTCHours() * 60 + b.getUTCMinutes() };
}

/** `[@Nombre](mention://user/ID/Nombre)`: la mención de Chatwoot que le llega como aviso a esa persona. Pura. */
export function mencionChatwoot(id: number, nombre: string): string {
  const limpio = nombre.replace(/[[\]()]/g, '').trim() || `Usuario ${id}`;
  return `[@${limpio}](mention://user/${id}/${encodeURIComponent(limpio)})`;
}

interface FilaFranja {
  id: string;
  usuario_id: string;
  nombre: string | null;
  dias: number[];
  desde: string;
  hasta: string;
  whatsapp_numero: string | null;
}

/**
 * (A): alertas al turno. Cuando la IA hace un traspaso por urgencia, caso especializado o queja, avisa a la persona de
 * turno, además de la nota interna que ya deja. Apagado por defecto. Canales (sin proveedores nuevos): mención en una nota
 * interna de Chatwoot (Chatwoot le avisa a la persona, también por correo si lo tiene activado), asignación de la conversación
 * (opcional, apagada: con una persona asignada la IA deja de contestar) y WhatsApp por la línea del negocio a un número
 * interno con plantilla aprobada (opcional, apagada). La alerta lleva solo motivo, línea y enlace: nunca texto sensible.
 */
@Injectable()
export class CasosAlertasTurno {
  private readonly log = new Logger('AlertasTurno');

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(RELOJ_PREVISIBLES) private readonly reloj: RelojPrevisibles,
    @Optional()
    @Inject(AdministracionChatwoot)
    private readonly chatwoot?: (Pick<AdministracionChatwoot, 'configurada' | 'asignarConversacion' | 'agentes' | 'bandejasConReparto'> & Partial<Pick<AdministracionChatwoot, 'asesoraActual'>>) | null,
    @Optional() @Inject(NotasPrivadasChatwoot) private readonly notas?: Pick<NotasPrivadasChatwoot, 'notaPrivada'> | null,
    @Optional() @Inject(PROVEEDOR_MENSAJERIA) private readonly mensajeria?: Pick<ProveedorMensajeria, 'enviar'> | null,
    @Optional() @Inject(Configuracion) private readonly configuracion?: Pick<Configuracion, 'chatwoot'> | null,
  ) {}

  //****  Agente (token de servicio)  ****//

  async alertar(cuerpo: unknown): Promise<RespuestaAlertaTurno> {
    const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Partial<PeticionAlertaTurno>;
    if (typeof o.conversacionId !== 'string' || !/^[0-9]{1,20}$/.test(o.conversacionId)) {
      throw new ErrorValidacion('Revisa la alerta.', [{ campo: 'conversacionId', mensaje: 'El número de la conversación.' }]);
    }
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return { estado: 'apagada' };
    const ajustes = await this.cargarAjustes(cuentaId);
    if (!ajustes.activo) return { estado: 'apagada' };
    const motivo = motivoAlertaDeAgente(o.motivo);
    if (!ajustes.motivos.includes(motivo)) return { estado: 'no_aplica' };
    const reciente = await this.db.query(
      `SELECT 1 FROM alertas_turno_envios WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND motivo = $3
          AND estado IN ('enviada', 'parcial') AND creado_en > $4::timestamptz - make_interval(mins => $5) LIMIT 1`,
      [cuentaId, o.conversacionId, motivo, this.reloj().toISOString(), ajustes.minutosSinRepetir],
    );
    if ((reciente.rowCount ?? 0) > 0) return { estado: 'repetida' };

    const persona = await this.personaDeTurno(cuentaId, ajustes);
    if (!persona) {
      await this.anotar(cuentaId, o.conversacionId, motivo, null, [], 'sin_turno', 'Nadie está de turno a esa hora y no hay persona de respaldo.');
      return { estado: 'sin_turno' };
    }
    const canales: string[] = [];
    const fallos: string[] = [];
    const conversacion = Number(o.conversacionId);
    const enlace = this.enlace(o.conversacionId);
    const linea = await this.nombreLinea(o.bandejaId ?? null);
    const idChatwoot = await this.usuarioChatwoot(cuentaId, persona.usuarioId);
    const nombre = persona.nombre ?? 'persona de turno';

    if (ajustes.mencionar) {
      if (idChatwoot === null) fallos.push('La persona de turno no tiene usuario de Chatwoot vinculado.');
      else if (!this.notas) fallos.push('Chatwoot no está disponible.');
      else {
        try {
          await this.notas.notaPrivada(conversacion, textoAlertaTurno(motivo, linea, enlace, mencionChatwoot(idChatwoot, nombre)));
          canales.push('mencion');
        } catch (error) {
          fallos.push(`Mención: ${(error as Error).message}`);
        }
      }
    }
    if (ajustes.asignar && idChatwoot !== null && this.chatwoot) {
      try {
        // Una conversación que ya tiene asesora no se le quita: el aviso (mención, WhatsApp) sí sale.
        const actual = this.chatwoot.asesoraActual ? await this.chatwoot.asesoraActual(conversacion) : null;
        if (actual === null) {
          await this.chatwoot.asignarConversacion(conversacion, idChatwoot);
          canales.push('asignacion');
        } else if (actual.id !== idChatwoot) {
          fallos.push('Ya tenía asesora: no se reasignó.');
        }
      } catch (error) {
        fallos.push(`Asignación: ${(error as Error).message}`);
      }
    }
    if (ajustes.whatsappActivo) {
      const r = await this.porWhatsapp(cuentaId, ajustes, persona.whatsapp, motivo, linea, enlace, o.conversacionId);
      if (r === 'ok') canales.push('whatsapp');
      else if (r) fallos.push(r);
    }
    const estado = canales.length === 0 ? 'fallida' : fallos.length ? 'parcial' : 'enviada';
    await this.anotar(cuentaId, o.conversacionId, motivo, persona.usuarioId, canales, estado, fallos.join(' ').slice(0, 200) || null);
    if (fallos.length) this.log.warn(`Alerta de turno de la conversación ${o.conversacionId}: ${fallos.join(' ').slice(0, 200)}`);
    return { estado };
  }

  /** Quién está de turno ahora (o el respaldo). La primera franja que cubre la hora; sin ninguna, el respaldo. */
  private async personaDeTurno(cuentaId: string, ajustes: AjustesAlertaTurno): Promise<{ usuarioId: string; nombre: string | null; whatsapp: string | null } | null> {
    const { dia, minutos } = relojBogota(this.reloj());
    const filas = await this.franjasDe(cuentaId);
    const f = filas.find(x => franjaDeTurno(x, dia, minutos));
    if (f) return { usuarioId: f.usuarioId, nombre: f.usuarioNombre, whatsapp: f.whatsappNumero };
    if (!ajustes.respaldoUsuarioId) return null;
    const u = await this.db.query<{ nombre_completo: string }>(`SELECT nombre_completo FROM usuarios u WHERE u.id = $2 AND ${PERSONA_DE_LA_NEGOCIO}`, [cuentaId, ajustes.respaldoUsuarioId]);
    return u.rows[0] ? { usuarioId: ajustes.respaldoUsuarioId, nombre: u.rows[0].nombre_completo, whatsapp: null } : null;
  }

  private async usuarioChatwoot(cuentaId: string, usuarioId: string): Promise<number | null> {
    const r = await this.db.query<{ chatwoot_user_id: number }>(`SELECT chatwoot_user_id FROM usuarios_chatwoot WHERE cuenta_id = $1 AND usuario_id = $2`, [cuentaId, usuarioId]);
    return r.rows[0] ? Number(r.rows[0].chatwoot_user_id) : null;
  }

  private enlace(conversacionId: string): string {
    const c = this.configuracion?.chatwoot;
    return c ? `${c.url}/app/accounts/${c.cuentaId}/conversations/${conversacionId}` : `conversación ${conversacionId}`;
  }

  private async nombreLinea(bandejaId: string | null): Promise<string> {
    if (!bandejaId || !/^[0-9]+$/.test(bandejaId)) return 'sin dato';
    try {
      const b = (await this.chatwoot?.bandejasConReparto())?.find(x => String(x.id) === bandejaId);
      return b?.nombre ?? `Línea ${bandejaId}`;
    } catch {
      return `Línea ${bandejaId}`;
    }
  }

  private async porWhatsapp(cuentaId: string, a: AjustesAlertaTurno, numero: string | null, motivo: MotivoAlertaTurno, linea: string, enlace: string, conv: string): Promise<'ok' | string> {
    if (!this.mensajeria || !a.whatsappPlantilla) return 'WhatsApp: falta la plantilla aprobada.';
    if (!numero) return 'WhatsApp: la persona de turno no tiene número interno.';
    try {
      const bandeja = await bandejaDePlantilla(this.db, cuentaId, a.whatsappPlantilla);
      const texto = textoAlertaTurno(motivo, linea, enlace, null);
      await this.mensajeria.enviar({
        destinatario: numero,
        nombre: 'Turno',
        texto,
        conversacion: 'como_esta',
        plantilla: a.whatsappPlantilla,
        variables: { body: [motivo, linea, enlace] },
        ...(bandeja ? { bandeja } : {}),
        referencia: `alerta-turno:${conv}:${randomUUID().slice(0, 8)}`,
      });
      return 'ok';
    } catch (error) {
      return `WhatsApp: ${(error as Error).message}`;
    }
  }

  private async anotar(cuentaId: string, conv: string, motivo: string, usuarioId: string | null, canales: string[], estado: string, detalle: string | null): Promise<void> {
    await this.db.query(
      `INSERT INTO alertas_turno_envios (id, cuenta_id, chatwoot_conversacion_id, motivo, usuario_id, canales, estado, detalle, creado_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [randomUUID(), cuentaId, conv, motivo, usuarioId, canales, estado, detalle, this.reloj().toISOString()],
    );
  }

  private async cuentaActiva(): Promise<string | null> {
    const r = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    return r.rows[0]?.id ?? null;
  }

  //****  Panel («Inteligencia artificial», ia:gestionar)  ****//

  private async cargarAjustes(cuentaId: string): Promise<AjustesAlertaTurno> {
    const r = await this.db.query<{
      activo: boolean; motivos: string[]; mencionar: boolean; asignar: boolean; respaldo_usuario_id: string | null;
      minutos_sin_repetir: number; whatsapp_activo: boolean; whatsapp_plantilla: string | null;
    }>(`SELECT * FROM alertas_turno_ajustes WHERE cuenta_id = $1`, [cuentaId]);
    const f = r.rows[0];
    if (!f) return { ...AJUSTES_ALERTA_TURNO_INICIALES, motivos: [...AJUSTES_ALERTA_TURNO_INICIALES.motivos] };
    return {
      activo: f.activo,
      motivos: MOTIVOS_ALERTA_TURNO.filter(m => f.motivos.includes(m)),
      mencionar: f.mencionar,
      asignar: f.asignar,
      respaldoUsuarioId: f.respaldo_usuario_id,
      minutosSinRepetir: Number(f.minutos_sin_repetir),
      whatsappActivo: f.whatsapp_activo,
      whatsappPlantilla: f.whatsapp_plantilla,
    };
  }

  private async franjasDe(cuentaId: string): Promise<FranjaAlertaTurno[]> {
    const r = await this.db.query<FilaFranja>(
      `SELECT f.id, f.usuario_id, u.nombre_completo AS nombre, f.dias, f.desde::text, f.hasta::text, f.whatsapp_numero
         FROM alertas_turno_franjas f JOIN usuarios u ON u.id = f.usuario_id WHERE f.cuenta_id = $1 ORDER BY f.creado_en, f.id`,
      [cuentaId],
    );
    return r.rows.map(f => ({
      id: f.id,
      usuarioId: f.usuario_id,
      usuarioNombre: f.nombre,
      dias: [...f.dias].map(Number).sort(),
      desde: f.desde.slice(0, 5),
      hasta: f.hasta.slice(0, 5),
      whatsappNumero: f.whatsapp_numero,
    }));
  }

  async vista(contexto: Contexto): Promise<VistaAlertasTurno> {
    const cuentaId = exigirCuenta(contexto);
    const personas = await this.db.query<{ id: string; nombre_completo: string; vinculado: boolean }>(
      `SELECT u.id, u.nombre_completo, (v.chatwoot_user_id IS NOT NULL) AS vinculado
         FROM usuarios u LEFT JOIN usuarios_chatwoot v ON v.cuenta_id = u.cuenta_id AND v.usuario_id = u.id
        WHERE ${PERSONA_DE_LA_NEGOCIO} ORDER BY lower(u.nombre_completo)`,
      [cuentaId],
    );
    const envios = await this.db.query<{
      id: string; chatwoot_conversacion_id: string; motivo: string; nombre: string | null; canales: string[]; estado: string; detalle: string | null; creado_en: Date | string;
    }>(
      `SELECT e.id, e.chatwoot_conversacion_id, e.motivo, u.nombre_completo AS nombre, e.canales, e.estado, e.detalle, e.creado_en
         FROM alertas_turno_envios e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.cuenta_id = $1 ORDER BY e.creado_en DESC LIMIT 15`,
      [cuentaId],
    );
    const ultimas: EnvioAlertaTurno[] = envios.rows.map(e => ({
      id: e.id,
      conversacionId: e.chatwoot_conversacion_id,
      motivo: e.motivo,
      usuarioNombre: e.nombre,
      canales: e.canales,
      estado: e.estado,
      detalle: e.detalle,
      creadoEn: new Date(e.creado_en).toISOString(),
    }));
    return {
      ajustes: await this.cargarAjustes(cuentaId),
      franjas: await this.franjasDe(cuentaId),
      personas: personas.rows.map(p => ({ id: p.id, nombre: p.nombre_completo, chatwootVinculado: p.vinculado })),
      ultimas,
    };
  }

  async cambiarAjustes(contexto: Contexto, cuerpo: unknown): Promise<VistaAlertasTurno> {
    const cuentaId = exigirCuenta(contexto);
    const errores = erroresCambioAjustesAlertaTurno(cuerpo);
    if (errores.length) throw new ErrorValidacion('Revisa los ajustes.', errores);
    const c = cuerpo as Partial<AjustesAlertaTurno>;
    if (c.respaldoUsuarioId) {
      const u = await this.db.query(`SELECT 1 FROM usuarios u WHERE u.id = $2 AND ${PERSONA_DE_LA_NEGOCIO}`, [cuentaId, c.respaldoUsuarioId]);
      if ((u.rowCount ?? 0) === 0) throw new ErrorValidacion('Revisa los ajustes.', [{ campo: 'respaldoUsuarioId', mensaje: 'Elige una persona activa del negocio.' }]);
    }
    const antes = await this.cargarAjustes(cuentaId);
    const nuevo: AjustesAlertaTurno = { ...antes, ...c, motivos: c.motivos ? MOTIVOS_ALERTA_TURNO.filter(m => c.motivos!.includes(m)) : antes.motivos };
    if (nuevo.whatsappActivo && !nuevo.whatsappPlantilla) {
      throw new ErrorValidacion('Revisa los ajustes.', [{ campo: 'whatsappPlantilla', mensaje: 'Para enviar por WhatsApp escribe el nombre de la plantilla aprobada.' }]);
    }
    await this.db.query(
      `INSERT INTO alertas_turno_ajustes (cuenta_id, activo, motivos, mencionar, asignar, respaldo_usuario_id, minutos_sin_repetir, whatsapp_activo, whatsapp_plantilla, actualizado_por, actualizado_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET activo = EXCLUDED.activo, motivos = EXCLUDED.motivos, mencionar = EXCLUDED.mencionar, asignar = EXCLUDED.asignar,
         respaldo_usuario_id = EXCLUDED.respaldo_usuario_id, minutos_sin_repetir = EXCLUDED.minutos_sin_repetir, whatsapp_activo = EXCLUDED.whatsapp_activo,
         whatsapp_plantilla = EXCLUDED.whatsapp_plantilla, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, nuevo.activo, nuevo.motivos, nuevo.mencionar, nuevo.asignar, nuevo.respaldoUsuarioId, nuevo.minutosSinRepetir, nuevo.whatsappActivo, nuevo.whatsappPlantilla?.trim() ?? null, contexto.actor.id],
    );
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'alertas_turno_ajustes_cambiados', recurso: 'alertas_turno', recursoId: null, solicitudId: contexto.solicitudId, antes: { ...antes }, despues: { ...nuevo } });
    return this.vista(contexto);
  }

  async crearFranja(contexto: Contexto, cuerpo: unknown): Promise<VistaAlertasTurno> {
    const cuentaId = exigirCuenta(contexto);
    const errores = erroresFranjaAlertaTurno(cuerpo);
    if (errores.length) throw new ErrorValidacion('Revisa el turno.', errores);
    const c = cuerpo as { usuarioId: string; dias: number[]; desde: string; hasta: string; whatsappNumero?: string | null };
    const u = await this.db.query(`SELECT 1 FROM usuarios u WHERE u.id = $2 AND ${PERSONA_DE_LA_NEGOCIO}`, [cuentaId, c.usuarioId]);
    if ((u.rowCount ?? 0) === 0) throw new ErrorValidacion('Revisa el turno.', [{ campo: 'usuarioId', mensaje: 'Elige una persona activa del negocio.' }]);
    const n = await this.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM alertas_turno_franjas WHERE cuenta_id = $1`, [cuentaId]);
    if (Number(n.rows[0]?.n ?? 0) >= LIMITES_ALERTA_TURNO.franjas) throw new ErrorValidacion('Demasiados turnos.', [{ campo: 'franjas', mensaje: `Hasta ${LIMITES_ALERTA_TURNO.franjas} turnos.` }]);
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO alertas_turno_franjas (id, cuenta_id, usuario_id, dias, desde, hasta, whatsapp_numero, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, cuentaId, c.usuarioId, [...c.dias].sort(), c.desde, c.hasta, c.whatsappNumero || null, contexto.actor.id],
    );
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'alertas_turno_franja_creada', recurso: 'alertas_turno_franja', recursoId: id, solicitudId: contexto.solicitudId, despues: { usuarioId: c.usuarioId, dias: c.dias, desde: c.desde, hasta: c.hasta } });
    return this.vista(contexto);
  }

  async borrarFranja(contexto: Contexto, id: string): Promise<VistaAlertasTurno> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos ese turno.');
    const r = await this.db.query(`DELETE FROM alertas_turno_franjas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    if ((r.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese turno.');
    await this.auditor.registrar({ cuentaId, actorId: contexto.actor.id, accion: 'alertas_turno_franja_borrada', recurso: 'alertas_turno_franja', recursoId: id, solicitudId: contexto.solicitudId, despues: {} });
    return this.vista(contexto);
  }
}

type Peticion = { contexto: Contexto };

/** `/api/ia/alertas-turno`: el módulo «Inteligencia artificial» (`ia:gestionar`). */
@Controller('ia/alertas-turno')
export class ControladorAlertasTurnoPanel {
  constructor(@Inject(CasosAlertasTurno) private readonly casos: CasosAlertasTurno) {}

  @Get()
  @Permiso('ia:gestionar')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  @Patch()
  @Permiso('ia:gestionar')
  ajustes(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.cambiarAjustes(p.contexto, cuerpo);
  }

  @Post('franjas')
  @HttpCode(200)
  @Permiso('ia:gestionar')
  crear(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearFranja(p.contexto, cuerpo);
  }

  @Delete('franjas/:id')
  @Permiso('ia:gestionar')
  borrar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.borrarFranja(p.contexto, id);
  }
}

/** `/api/interno/agente/alerta-turno`: el agente (token de servicio). */
@Controller('interno/agente')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorAlertasTurnoAgente {
  constructor(@Inject(CasosAlertasTurno) private readonly casos: CasosAlertasTurno) {}

  @Post('alerta-turno')
  @HttpCode(200)
  alertar(@Body() cuerpo: unknown) {
    return this.casos.alertar(cuerpo);
  }
}
