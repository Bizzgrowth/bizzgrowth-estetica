import { Controller, Get, Header, Inject, Injectable, Query, Req } from '@nestjs/common';
import {
  DIAS_MAXIMOS_RENDIMIENTO_IA,
  DIAS_POR_DEFECTO_RENDIMIENTO_IA,
  type LineaRendimientoIa,
  type RendimientoIaVista,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { type ConversacionDerivada, diaBogota } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { FESTIVOS_NACIONALES } from '../protocolos/motor-protocolos';
import { minutosDe } from '../vigilancia-traspasos/regla-traspasos';
import { personasDeCohorte } from './personas-de-cohorte';
import { LINEAS_EMBUDO } from './embudo-ia';
import { type HorarioNegocio, type SenalesAsesoria, type VinculoAsesora, bandejasDe, calcularRendimiento, diasEntre, minutosDeHora, nuevaDelPeriodo } from './rendimiento-ia';

/**
 * Lo que se lee del sincronizador: las conversaciones en memoria y las líneas que atienden solo personas (por QR y
 * oficiales adicionales), con su rótulo.
 */
export type PuertoLecturaRendimiento = Pick<SincronizadorChatwoot, 'estado' | 'todas'> &
  Partial<Pick<SincronizadorChatwoot, 'bandejasQr' | 'bandejasOficiales' | 'lineaSinIa'>>;

/** Varias personas mirando Supervisión no repiten el cálculo: vale este tiempo por cuenta, rango y línea. */
export const CACHE_RENDIMIENTO_MS = 60_000;

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const vacio = (v: unknown) => v === undefined || v === null || v === '';

/** Valida el rango y la línea. Sin fechas: los últimos 14 días, hoy incluido. Puro. */
export function validarRango(desde: unknown, hasta: unknown, linea: unknown, ahora: number): { desde: string; hasta: string; linea: LineaRendimientoIa } {
  const lineaOk = vacio(linea) ? 'ambas' : String(linea);
  const validas = ['ambas', ...LINEAS_EMBUDO.map(l => l.codigo), 'sin_ia'];
  if (!validas.includes(lineaOk)) {
    throw new ErrorValidacion('Línea inválida.', [{ campo: 'linea', mensaje: `Una de: ${validas.join(', ')}.` }]);
  }
  const h = vacio(hasta) ? diaBogota(ahora) : String(hasta);
  const valido = (v: string) => DIA.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
  if (!valido(h)) throw new ErrorValidacion('Fecha inválida.', [{ campo: 'hasta', mensaje: 'Usa el formato AAAA-MM-DD.' }]);
  const d = vacio(desde)
    ? new Date(Date.parse(`${h}T12:00:00Z`) - (DIAS_POR_DEFECTO_RENDIMIENTO_IA - 1) * 86_400_000).toISOString().slice(0, 10)
    : String(desde);
  if (!valido(d)) throw new ErrorValidacion('Fecha inválida.', [{ campo: 'desde', mensaje: 'Usa el formato AAAA-MM-DD.' }]);
  if (d > h) throw new ErrorValidacion('El rango está al revés.', [{ campo: 'desde', mensaje: 'La fecha de inicio no puede ser posterior a la final.' }]);
  if (diasEntre(d, h).length > DIAS_MAXIMOS_RENDIMIENTO_IA) {
    throw new ErrorValidacion('El rango es muy largo.', [{ campo: 'desde', mensaje: `Como máximo ${DIAS_MAXIMOS_RENDIMIENTO_IA} días.` }]);
  }
  return { desde: d, hasta: h, linea: lineaOk as LineaRendimientoIa };
}

/**
 * «Rendimiento de la IA» en Supervisión. Lee la foto del sincronizador (en memoria: sin llamadas a Chatwoot ni lectura
 * de mensajes) y pocas consultas al CRM: el horario de atención, las reservas confirmadas de la agenda de la IA y los
 * movimientos a mano a una etapa de asesoría de las conversaciones de la cohorte (la misma regla del embudo de la IA)
 * y el vínculo de cada asesora de Chatwoot con su usuario del CRM. Sin texto de conversaciones y sin cifras de dinero
 * ni de uso del servicio.
 */
@Injectable()
export class CasosRendimientoIa {
  private readonly cache = new Map<string, { hasta: number; vista: RendimientoIaVista }>();
  /** Solo las pruebas lo cambian. */
  entorno: NodeJS.ProcessEnv = process.env;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(SincronizadorChatwoot) private readonly lectura: PuertoLecturaRendimiento,
  ) {}

  async vista(contexto: Contexto, desdeCrudo?: unknown, hastaCrudo?: unknown, lineaCruda?: unknown, ahora: number = Date.now()): Promise<RendimientoIaVista> {
    const cuentaId = exigirCuenta(contexto);
    const { desde, hasta, linea } = validarRango(desdeCrudo, hastaCrudo, lineaCruda, ahora);
    const clave = `${cuentaId}|${desde}|${hasta}|${linea}`;
    const guardada = this.cache.get(clave);
    if (guardada && guardada.hasta > ahora) return guardada.vista;

    const estado = this.lectura.estado();
    const base = { linea, desde, hasta, calculadoEn: new Date(ahora).toISOString() };
    const esperaMin = minutosDe(this.entorno).minutos;
    if (!estado.disponible) {
      const conectando = estado.conectando === true;
      return {
        ...base,
        disponible: false,
        conectando,
        aviso: conectando
          ? 'Conectando con Chatwoot… tarda unos minutos después de una actualización; las cifras aparecen aquí cuando termine.'
          : 'El CRM no está leyendo Chatwoot en este momento.',
        resumen: {
          conversaciones: 0,
          soloIa: null,
          porcentajeSoloIa: null,
          traspasadas: 0,
          ventanaAbierta: 0,
          sinRespuestaAun: 0,
          esperaMin,
          asesoriaAgendada: 0,
          porcentajeAgendada: null,
          agendadaIaSola: 0,
          agendadaIaConPersona: 0,
          agendadaPersona: 0,
          ventanaAsesoriaAbierta: 0,
          conversacionesSinIa: 0,
        },
        porDia: [],
        porSemana: [],
        porLinea: [],
        motivos: [],
        filas: [],
        indicadores: [],
        notas: [],
      };
    }

    const conversaciones = this.lectura.todas();
    const lineasSinIa = this.lineasSinIa();
    const bandejas = bandejasDe(linea, lineasSinIa);
    const cohorte = conversaciones.filter(c => bandejas.has(c.bandejaId) && nuevaDelPeriodo(c, desde, hasta));
    const [horario, senales, vinculos] = await Promise.all([this.horario(cuentaId), this.senales(cuentaId, cohorte), this.vinculos(cuentaId)]);
    const calculo = calcularRendimiento({ conversaciones, linea, desde, hasta, ahora, esperaMin, horario, festivos: FESTIVOS_NACIONALES, lineasSinIa, senales, vinculos });
    const vista: RendimientoIaVista = { ...base, disponible: true, aviso: null, ...calculo };
    this.cache.set(clave, { hasta: ahora + CACHE_RENDIMIENTO_MS, vista });
    for (const [k, v] of [...this.cache]) if (v.hasta <= ahora) this.cache.delete(k);
    return vista;
  }

  /** El horario de atención del negocio (el de la agenda de la IA), o `null` si no hay ningún día activo. */
  private async horario(cuentaId: string): Promise<HorarioNegocio | null> {
    const filas = await this.db.query<{ dia_semana: number; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, hora_inicio::text, hora_fin::text FROM agenda_ia_horario WHERE cuenta_id = $1 AND activo`,
      [cuentaId],
    );
    if (filas.rows.length === 0) return null;
    return new Map(filas.rows.map(f => [Number(f.dia_semana), { inicio: minutosDeHora(f.hora_inicio), fin: minutosDeHora(f.hora_fin) }]));
  }

  /** Las bandejas por QR y las oficiales adicionales que lee el CRM, con su rótulo («WhatsApp QR · …»). */
  private lineasSinIa(): Map<number, string> {
    const ids = new Set([...(this.lectura.bandejasQr?.() ?? []), ...(this.lectura.bandejasOficiales?.() ?? [])]);
    return new Map([...ids].sort((a, b) => a - b).map(id => [id, this.lectura.lineaSinIa?.(id) ?? `Línea ${id}`]));
  }

  /**
   * Para cada conversación de la cohorte: cuándo apartó la IA el cupo de su primera reserva que quedó confirmada (por la
   * IA o por una persona) y el primer movimiento a mano a una etapa de asesoría (`personasDeCohorte`, la del embudo).
   * Solo ids y fechas: nada de clientes.
   */
  private async senales(cuentaId: string, cohorte: readonly ConversacionDerivada[]): Promise<Map<number, SenalesAsesoria>> {
    const salida = new Map<number, SenalesAsesoria>();
    if (cohorte.length === 0) return salida;
    const senal = (id: number): SenalesAsesoria => salida.get(id) ?? salida.set(id, { reservaConfirmadaEn: null, pipelineEn: null }).get(id)!;
    const [reservas, personas] = await Promise.all([
      this.db.query<{ conversacion: string; apartada: Date | string }>(
        `SELECT chatwoot_conversacion_id AS conversacion, min(creado_en) AS apartada
           FROM agenda_ia_reservas
          WHERE cuenta_id = $1 AND estado = 'confirmada' AND chatwoot_conversacion_id = ANY($2::text[])
          GROUP BY chatwoot_conversacion_id`,
        [cuentaId, cohorte.map(c => String(c.id))],
      ),
      personasDeCohorte(this.db, cuentaId, cohorte),
    ]);
    for (const r of reservas.rows) senal(Number(r.conversacion)).reservaConfirmadaEn = new Date(r.apartada).getTime();
    for (const [id, en] of personas.citaEnPipeline) senal(id).pipelineEn = en;
    return salida;
  }

  /** El vínculo de «Asesoras en Chatwoot»: usuario de Chatwoot → usuario del CRM (activo o no: su historia sigue siendo suya). */
  private async vinculos(cuentaId: string): Promise<Map<number, VinculoAsesora>> {
    const filas = await this.db.query<{ chatwoot_user_id: number | string; usuario_id: string; nombre: string }>(
      `SELECT v.chatwoot_user_id, v.usuario_id, u.nombre_completo AS nombre
         FROM usuarios_chatwoot v JOIN usuarios u ON u.id = v.usuario_id
        WHERE v.cuenta_id = $1`,
      [cuentaId],
    );
    return new Map(filas.rows.map(f => [Number(f.chatwoot_user_id), { usuarioId: f.usuario_id, nombre: f.nombre }]));
  }
}

type Peticion = { contexto: Contexto };

/**
 * `GET /api/ejecutivo/rendimiento-ia?desde=AAAA-MM-DD&hasta=AAAA-MM-DD&linea=ambas|<código de línea>|sin_ia`. Solo lectura, con el
 * permiso de Supervisión (`panel:ejecutivo`), el mismo que el resto de la página.
 */
@Controller('ejecutivo/rendimiento-ia')
export class ControladorRendimientoIa {
  constructor(@Inject(CasosRendimientoIa) private readonly casos: CasosRendimientoIa) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion, @Query('desde') desde?: string, @Query('hasta') hasta?: string, @Query('linea') linea?: string) {
    return this.casos.vista(p.contexto, desde, hasta, linea);
  }
}
