import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Body, Controller, Get, Header, Inject, Injectable, Logger, type OnModuleInit, Optional, Put, Req } from '@nestjs/common';
import {
  ENVIO_AGENDADAS_POR_DEFECTO,
  FabricaRol,
  FILAS_CORREO_AGENDADAS,
  FRECUENCIAS_ENVIO_AGENDADAS,
  MAX_DESTINATARIOS_AVISOS,
  horaEnPalabras,
  leerDestinatariosAvisos,
  type AbonoCita,
  type AgendadasVista,
  type AvisoMarketingParaServidor,
  type DetalleCampo,
  type EnvioAgendadas,
  type EnvioAgendadasVista,
  type FrecuenciaEnvioAgendadas,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { CasosAgendadas } from './agendadas';

/** El trabajo que revisa cada hora a quién le toca el reporte. Cinco minutos después de la hora en punto. */
export const TRABAJO_ENVIO_AGENDADAS = 'supervision:agendadas-correo';
export const CRON_ENVIO_AGENDADAS = '5 * * * *';

const ZONA = ZONA_HORARIA;
const HORA_BOGOTA = new Intl.DateTimeFormat('en-US', { timeZone: ZONA, hour: 'numeric', hourCycle: 'h23' });
const FECHA_LARGA = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long' });
const FECHA_HORA = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const SOLO_HORA = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, hour: 'numeric', minute: '2-digit' });
const PESOS = new Intl.NumberFormat('es-CO');

const ABONO: Readonly<Record<AbonoCita, string>> = {
  validado: 'abonó',
  por_validar: 'pago por validar',
  enlace_enviado: 'enlace de pago enviado',
  sin_pago: 'sin abono',
};

/** La hora del negocio (0 a 23) de un instante. Pura. */
export function horaBogota(ahora: Date): number {
  return Number(HORA_BOGOTA.format(ahora)) % 24;
}

/** El inicio de la hora (instante UTC) en que cae `ahora`: la llave para no mandar dos veces en la misma hora. Pura. */
export function inicioDeHora(ahora: Date): Date {
  return new Date(Math.floor(ahora.getTime() / 3_600_000) * 3_600_000);
}

/** Si a esta hora del negocio le toca salir al reporte. Pura. */
export function tocaEnviar(e: Pick<EnvioAgendadas, 'activo' | 'frecuencia' | 'horaDesde' | 'horaHasta' | 'destinatarios'>, hora: number): boolean {
  if (!e.activo || e.destinatarios.length === 0) return false;
  return e.frecuencia === 'dia' ? hora === e.horaDesde : hora >= e.horaDesde && hora <= e.horaHasta;
}

/** Valida lo que manda el panel. Lanza `ErrorValidacion` con el detalle por campo. Pura. */
export function validarEnvioAgendadas(cuerpo: unknown): EnvioAgendadas {
  const o = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const detalles: DetalleCampo[] = [];
  if (typeof o['activo'] !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'Sí o no.' });
  const frecuencia = o['frecuencia'];
  if (!FRECUENCIAS_ENVIO_AGENDADAS.includes(frecuencia as FrecuenciaEnvioAgendadas)) detalles.push({ campo: 'frecuencia', mensaje: 'Cada hora o cada día.' });
  const hora = (v: unknown, campo: string) => {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23) return v;
    detalles.push({ campo, mensaje: 'Una hora del día, de 0 a 23.' });
    return 0;
  };
  const horaDesde = hora(o['horaDesde'], 'horaDesde');
  const horaHasta = frecuencia === 'dia' ? horaDesde : hora(o['horaHasta'], 'horaHasta');
  if (horaHasta < horaDesde) detalles.push({ campo: 'horaHasta', mensaje: 'La última hora no puede ir antes de la primera.' });
  const lectura = leerDestinatariosAvisos(o['destinatarios']);
  if (!lectura.ok) detalles.push({ campo: 'destinatarios', mensaje: lectura.motivo });
  if (lectura.ok && o['activo'] === true && lectura.destinatarios.length === 0) detalles.push({ campo: 'destinatarios', mensaje: 'Agrega al menos un correo para encenderlo.' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa el envío por correo.', detalles);
  return { activo: o['activo'] as boolean, frecuencia: frecuencia as FrecuenciaEnvioAgendadas, horaDesde, horaHasta, destinatarios: lectura.ok ? lectura.destinatarios : [] };
}

/** «La IA: 3 · Ana: 2» con lo de mayor a menor. Pura. */
function conteos(lista: AgendadasVista['totales']['porQuien']): string {
  return lista.length ? lista.map(c => `${c.nombre}: ${c.total}`).join(' · ') : '—';
}

/**
 * El correo del reporte, sin nombres de clientes: totales, por quién, por línea y una fila por agendamiento (hora en que
 * se agendó, quién, la cita, el profesional, la línea y el abono). Pura.
 */
export function redactarReporteAgendadas(v: AgendadasVista, e: EnvioAgendadas, ahora: Date): Omit<AvisoMarketingParaServidor, 'id' | 'destinatarios'> {
  const t = v.totales;
  const dia = FECHA_LARGA.format(ahora);
  const hasta = SOLO_HORA.format(ahora);
  const filas: Array<[string, string]> = [
    ['Agendadas', `${t.agendadas} (${t.porIa} por la IA, ${t.porPersonas} por el equipo${t.sinDato ? `, ${t.sinDato} sin dato de quién` : ''})`],
    ['Con abono', t.conAbono ? `${t.conAbono}, por $${PESOS.format(t.abonadoCop)}` : 'Ninguna todavía'],
    ['Por quién', conteos(t.porQuien)],
    ['Por línea', conteos(t.porLinea)],
  ];
  for (const f of v.filas.slice(0, FILAS_CORREO_AGENDADAS)) {
    const partes = [
      `Agendó: ${f.quien}${f.confirmoNombre ? ` (confirmó ${f.confirmoNombre})` : ''}`,
      f.citaInicio ? `cita: ${FECHA_HORA.format(new Date(f.citaInicio))}` : 'sin fecha de cita',
      f.profesional ? `con ${f.profesional}` : null,
      f.lineaNombre ? `línea ${f.lineaNombre}` : null,
      f.abono ? ABONO[f.abono] : null,
    ].filter((p): p is string => !!p);
    filas.push([SOLO_HORA.format(new Date(f.agendadaEn)), partes.join(' · ')]);
  }
  const resto = v.filas.length - FILAS_CORREO_AGENDADAS;
  const cada = e.frecuencia === 'dia' ? `cada día a las ${horaEnPalabras(e.horaDesde)}` : e.horaDesde === e.horaHasta ? `cada día a las ${horaEnPalabras(e.horaDesde)}` : `cada hora, de ${horaEnPalabras(e.horaDesde)} a ${horaEnPalabras(e.horaHasta)}`;
  return {
    tipo: 'reporte',
    asunto: `Agendadas hoy: ${t.agendadas} (corte ${hasta})`,
    titulo: `Asesorías agendadas el ${dia}, hasta las ${hasta}`,
    filas,
    nota: `${resto > 0 ? `Y ${resto} más. ` : ''}El detalle con el nombre de cada cliente está en el CRM, en Supervisión › Agendadas hoy.${v.aviso ? ` ${v.aviso}` : ''}`,
    pie: `Este reporte lo envía el CRM del negocio ${cada}. Quién lo recibe y cuándo se cambia en el CRM, en Supervisión › Agendadas hoy › Enviar por correo.`,
  };
}

interface FilaEnvio {
  activo: boolean;
  frecuencia: FrecuenciaEnvioAgendadas;
  hora_desde: number;
  hora_hasta: number;
  destinatarios: string[] | null;
  ultimo_envio_hora: Date | string | null;
  actualizado_en: Date | string;
  actualizado_por_nombre: string | null;
}

const iso = (v: Date | string | null): string | null => (v ? new Date(v).toISOString() : null);

/**
 * «Agendadas hoy» por correo (182). La configuración es una fila por negocio (`reporte_agendadas_envio`); el trabajo
 * {@link TRABAJO_ENVIO_AGENDADAS} corre cada hora, arma el reporte del día con {@link CasosAgendadas} y deja el correo en
 * la cola de los avisos (`avisos_marketing_envios`, alcance `reporte`), que el monitoreo del servidor envía con su
 * servidor de correo. Una sola vez por hora y negocio aunque el trabajo corra dos veces (`ultimo_envio_hora`).
 */
@Injectable()
export class CasosEnvioAgendadas implements OnModuleInit {
  private readonly log = new Logger('EnvioAgendadas');

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(CasosAgendadas) private readonly agendadas: Pick<CasosAgendadas, 'vista'>,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'programar'> | null,
  ) {}

  onModuleInit(): void {
    if (!this.colas) return;
    this.colas.registrar(TRABAJO_ENVIO_AGENDADAS, () => this.enviarLosQueTocan());
    void this.colas.programar('scheduled', TRABAJO_ENVIO_AGENDADAS, CRON_ENVIO_AGENDADAS);
  }

  async vista(contexto: Contexto): Promise<EnvioAgendadasVista> {
    const fila = await this.leer(exigirCuenta(contexto));
    const e = fila ? this.desdeFila(fila) : ENVIO_AGENDADAS_POR_DEFECTO;
    return {
      ...e,
      maximo: MAX_DESTINATARIOS_AVISOS,
      actualizadoPor: fila?.actualizado_por_nombre ?? null,
      actualizadoEn: fila ? iso(fila.actualizado_en) : null,
      ultimoEnvio: fila ? iso(fila.ultimo_envio_hora) : null,
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown): Promise<EnvioAgendadasVista> {
    const cuentaId = exigirCuenta(contexto);
    const nuevo = validarEnvioAgendadas(cuerpo);
    const antes = await this.leer(cuentaId);
    await this.db.query(
      `INSERT INTO reporte_agendadas_envio (cuenta_id, activo, frecuencia, hora_desde, hora_hasta, destinatarios, actualizado_por, actualizado_en)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7, now())
       ON CONFLICT (cuenta_id) DO UPDATE SET activo = EXCLUDED.activo, frecuencia = EXCLUDED.frecuencia, hora_desde = EXCLUDED.hora_desde,
         hora_hasta = EXCLUDED.hora_hasta, destinatarios = EXCLUDED.destinatarios, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [cuentaId, nuevo.activo, nuevo.frecuencia, nuevo.horaDesde, nuevo.horaHasta, nuevo.destinatarios, contexto.actor.id],
    );
    // Sin los correos en la auditoría: cuántos y sus dominios, como las listas de avisos.
    const resumen = (e: EnvioAgendadas) => ({
      activo: e.activo,
      frecuencia: e.frecuencia,
      horaDesde: e.horaDesde,
      horaHasta: e.horaHasta,
      correos: e.destinatarios.length,
      dominios: [...new Set(e.destinatarios.map(c => c.slice(c.lastIndexOf('@') + 1)))].sort(),
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'agendadas_envio_cambiado',
      recurso: 'reporte_agendadas_envio',
      recursoId: null,
      antes: antes ? resumen(this.desdeFila(antes)) : null,
      despues: resumen(nuevo),
      solicitudId: contexto.solicitudId,
    });
    return this.vista(contexto);
  }

  /** El trabajo de cada hora: deja en la cola el correo de cada negocio a la que le toca. Devuelve cuántos encoló. */
  async enviarLosQueTocan(ahora: Date = new Date()): Promise<{ encolados: number }> {
    const hora = horaBogota(ahora);
    const llave = inicioDeHora(ahora);
    const filas = await this.db.query<FilaEnvio & { cuenta_id: string }>(
      `SELECT cuenta_id, activo, frecuencia, hora_desde, hora_hasta, destinatarios, ultimo_envio_hora, actualizado_en, NULL AS actualizado_por_nombre
         FROM reporte_agendadas_envio WHERE activo`,
    );
    let encolados = 0;
    for (const fila of filas.rows) {
      const e = this.desdeFila(fila);
      if (!tocaEnviar(e, hora)) continue;
      // Se reclama la hora antes de armar el correo: otra vuelta del trabajo en la misma hora no lo repite.
      const reclamada = await this.db.query(
        `UPDATE reporte_agendadas_envio SET ultimo_envio_hora = $2
          WHERE cuenta_id = $1 AND activo AND ultimo_envio_hora IS DISTINCT FROM $2::timestamptz`,
        [fila.cuenta_id, llave.toISOString()],
      );
      if ((reclamada.rowCount ?? 0) === 0) continue;
      try {
        const contexto = contextoDelSistema(fila.cuenta_id);
        const vista = await this.agendadas.vista(contexto, undefined, undefined, undefined, undefined, ahora.getTime());
        const correo = redactarReporteAgendadas(vista, e, ahora);
        const id = randomUUID();
        await this.db.query(
          `INSERT INTO avisos_marketing_envios (id, cuenta_id, creado_por, alcance, motivo, quien, destinatarios, estado, correo)
           VALUES ($1, $2, NULL, 'reporte', NULL, 'CRM', $3::text[], 'pendiente', $4::jsonb)`,
          [id, fila.cuenta_id, e.destinatarios, JSON.stringify(correo)],
        );
        await this.auditor.registrar({
          cuentaId: fila.cuenta_id,
          actorId: null,
          accion: 'agendadas_reporte_encolado',
          recurso: 'aviso_marketing',
          recursoId: id,
          antes: null,
          despues: { agendadas: vista.totales.agendadas, correos: e.destinatarios.length },
          solicitudId: randomUUID(),
        });
        encolados += 1;
      } catch (error) {
        this.log.error(`No se pudo armar el reporte de agendadas: ${(error as Error).message}`);
      }
    }
    return { encolados };
  }

  private async leer(cuentaId: string): Promise<FilaEnvio | null> {
    const r = await this.db.query<FilaEnvio>(
      `SELECT e.activo, e.frecuencia, e.hora_desde, e.hora_hasta, e.destinatarios, e.ultimo_envio_hora, e.actualizado_en,
              u.nombre_completo AS actualizado_por_nombre
         FROM reporte_agendadas_envio e LEFT JOIN usuarios u ON u.id = e.actualizado_por WHERE e.cuenta_id = $1`,
      [cuentaId],
    );
    return r.rows[0] ?? null;
  }

  private desdeFila(f: FilaEnvio): EnvioAgendadas {
    return {
      activo: f.activo === true,
      frecuencia: f.frecuencia,
      horaDesde: Number(f.hora_desde),
      horaHasta: Number(f.hora_hasta),
      destinatarios: Array.isArray(f.destinatarios) ? f.destinatarios : [],
    };
  }
}

/** El contexto con que el trabajo arma el reporte de un negocio: sin persona detrás, solo la cuenta. */
export function contextoDelSistema(cuentaId: string): Contexto {
  return {
    solicitudId: randomUUID(),
    cuentaId,
    actor: { id: '00000000-0000-0000-0000-000000000000', rol: 'user', cuentaId, email: 'sistema', nombreCompleto: 'CRM', estado: 'activo' },
    rol: FabricaRol.desde('user'),
  };
}

type Peticion = { contexto: Contexto };

/** `GET|PUT /api/ejecutivo/agendadas/envio`: con el permiso de Supervisión (`panel:ejecutivo`); Auditoría solo lee. */
@Controller('ejecutivo/agendadas/envio')
export class ControladorEnvioAgendadas {
  constructor(@Inject(CasosEnvioAgendadas) private readonly casos: CasosEnvioAgendadas) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion) {
    return this.casos.vista(p.contexto);
  }

  @Put()
  @Permiso('panel:ejecutivo')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }
}
