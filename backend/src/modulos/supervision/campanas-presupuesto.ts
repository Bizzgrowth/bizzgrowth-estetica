import { inicioDiaEnZona } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import type { Auditor } from '../../nucleo/auditor';
import type { BaseDatos } from '../../nucleo/base-datos';
import { parametroNegocio } from '../interruptores/estado';
import { fechaBogota } from '../protocolos/motor-protocolos';

/**
 * Presupuesto de mensajería de las campañas, con alerta al 80 % y pausa al
 * 100 % (spec de P5 l.85-91; prerrequisito 4 de
 * `OPCIONES_ENVIO_CAMPANAS`)..
 *
 * **Sin tarifa inventada.** Meta cobra «per message we deliver»
 * (ayuda de facturación de WhatsApp Business) y su tarifa por mercado y
 * categoría no se fija en el código. Por eso el costo por mensaje
 * es configuración (`CRM_ENVIO_CAMPANAS_COSTO_MENSAJE`) y va **vacío** por
 * defecto: **sin tarifa no hay alerta ni pausa**, y la pantalla lo dice. Lo
 * mismo sin presupuesto (`CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES`). Con los dos:
 *
 * - **Consumo del mes** (calendario del negocio) = envíos de campaña
 *   **tomados** este mes en la cuenta (`envios_campana.reservado_en`) × costo.
 *   Se cuentan los tomados y no solo los entregados: es la cota de arriba
 *   (un envío tomado pudo salir aunque no se confirmara), ante la duda, más.
 * - **Alerta al 80 %**: una vez por mes, en `alertas_presupuesto_campanas` y en
 *   la auditoría; la pantalla la muestra a quien ve las campañas. A qué roles
 *   más se avisa es `[PENDIENTE CLIENTE]` (spec l.87: «los roles definidos»).
 * - **Pausa al 100 %**: no se toma un envío si con él el consumo pasaría del
 *   presupuesto. Se mira antes de cada mensaje y otra vez dentro de la reserva
 *   (bloqueo por cuenta), así que dos «Enviar» a la vez no lo pasan. Solo
 *   campañas: los mensajes operacionales (confirmaciones, P4) no cuentan ni
 *   se pausan.
 *
 * Los importes van en millonésimas (enteros): sin coma flotante.
 */

export const VARIABLE_COSTO_MENSAJE = 'CRM_ENVIO_CAMPANAS_COSTO_MENSAJE';
export const VARIABLE_PRESUPUESTO_MES = 'CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES';
export const VARIABLE_MONEDA = 'CRM_ENVIO_CAMPANAS_MONEDA';

export const UMBRAL_ALERTA = 80;
export const UMBRAL_PAUSA = 100;

const MILLONESIMAS = 1_000_000;
/** Topes de cordura: un costo por mensaje de más de 1.000.000 o un presupuesto de más de 10^9 es un error de tecleo. */
const COSTO_MAXIMO = 1_000_000 * MILLONESIMAS;
const PRESUPUESTO_MAXIMO = 1_000_000_000 * MILLONESIMAS;

export interface ConfigPresupuesto {
  /** Costo de un mensaje de campaña, en millonésimas de la moneda. `null`: sin tarifa. */
  costoMensaje: number | null;
  /** Presupuesto del mes, en millonésimas. `null`: sin presupuesto. */
  presupuestoMes: number | null;
  /** Código de la moneda, solo para mostrar (`COP`, `USD`). */
  moneda: string | null;
}

export const SIN_PRESUPUESTO: ConfigPresupuesto = { costoMensaje: null, presupuestoMes: null, moneda: null };

/**
 * Sin tarifa (`CRM_ENVIO_CAMPANAS_COSTO_MENSAJE`, vacía hasta tener la de Meta descargada) o sin presupuesto del mes
 * (`CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES`) no hay alerta al 80 % ni pausa al 100 %.: sin nombres de variables.
 */
// los textos que ve el negocio no hablan de dinero, tarifas ni gasto; solo del límite de mensajes.
export const PRESUPUESTO_SIN_TARIFA =
  'Aún no hay un límite mensual de mensajes de campaña: no hay aviso ni pausa por límite.';

export const PRESUPUESTO_AGOTADO =
  'Se alcanzó el límite de mensajes de campaña de este mes; los envíos siguen el mes próximo. Lo pendiente sigue pendiente.';

/**
 * Un importe en texto («120», «0.0125», «1.500,5» no: sin separador de
 * miles) → millonésimas. `null` si no es un número positivo con hasta 6
 * decimales (punto o coma decimal).
 */
export function aMillonesimas(texto: string): number | null {
  const limpio = texto.trim();
  const partes = /^[1-9]\d{0,2}\.\d{3}$/.test(limpio) ? null : /^(\d{1,10})(?:[.,](\d{1,6}))?$/.exec(limpio);
  if (!partes) return null;
  const entero = Number(partes[1]);
  const decimales = Number((partes[2] ?? '').padEnd(6, '0') || '0');
  const valor = entero * MILLONESIMAS + decimales;
  return valor > 0 ? valor : null;
}

/** Millonésimas → texto con los decimales que hagan falta («12.5», «0.0125», «100»). */
export function deMillonesimas(valor: number): string {
  const entero = Math.floor(valor / MILLONESIMAS);
  const resto = String(valor % MILLONESIMAS).padStart(6, '0').replace(/0+$/, '');
  return resto ? `${entero}.${resto}` : String(entero);
}

export interface LecturaPresupuesto {
  config: ConfigPresupuesto;
  /** Valores que no se entienden: con el envío encendido, dejan el envío sin configurar. */
  faltas: string[];
  avisos: string[];
}

/** Lee el presupuesto del entorno. No lanza. */
export function presupuestoDesdeEntorno(entorno: NodeJS.ProcessEnv): LecturaPresupuesto {
  const faltas: string[] = [];
  const avisos: string[] = [];
  const leer = (variable: string, maximo: number): number | null => {
    const crudo = (entorno[variable] ?? '').trim();
    if (!crudo) return null;
    const valor = aMillonesimas(crudo);
    if (valor === null || valor > maximo) {
      faltas.push(`${variable === VARIABLE_COSTO_MENSAJE ? 'El costo por mensaje' : 'El presupuesto del mes'} está mal configurado (un número positivo, hasta 6 decimales, sin separador de miles): no se envía.`);
      return null;
    }
    return valor;
  };
  const costoMensaje = leer(VARIABLE_COSTO_MENSAJE, COSTO_MAXIMO);
  // El presupuesto que guardó el negocio junto al envío (Campañas, 195) manda: entero, en la moneda de la tarifa; 0 = sin
  // presupuesto. Sin él, el del servidor.
  const presupuestoCrm = parametroNegocio('envio_campanas', 'presupuesto_mes', entorno);
  const presupuestoMes =
    presupuestoCrm.origen === 'crm' ? (presupuestoCrm.valor > 0 ? presupuestoCrm.valor * MILLONESIMAS : null) : leer(VARIABLE_PRESUPUESTO_MES, PRESUPUESTO_MAXIMO);
  const monedaCruda = (entorno[VARIABLE_MONEDA] ?? '').trim().toUpperCase();
  const moneda = /^[A-Z]{3}$/.test(monedaCruda) ? monedaCruda : null;
  if (monedaCruda && !moneda) avisos.push('La moneda del presupuesto no es un código de tres letras (por ejemplo, USD): no se usa.');
  if ((costoMensaje === null) !== (presupuestoMes === null) && faltas.length === 0) avisos.push(PRESUPUESTO_SIN_TARIFA);
  return { config: { costoMensaje, presupuestoMes, moneda }, faltas, avisos };
}

/** ¿Hay tarifa y presupuesto? Solo entonces hay alerta y pausa. */
export function presupuestoActivo(config: ConfigPresupuesto | null | undefined): config is ConfigPresupuesto & { costoMensaje: number; presupuestoMes: number } {
  return Boolean(config && config.costoMensaje !== null && config.presupuestoMes !== null);
}

/** Medianoche (zona del negocio) del día 1 del mes de `momento`. */
export function inicioDelMesBogota(momento: Date): Date {
  return inicioDiaEnZona(`${fechaBogota(momento).slice(0, 7)}-01`);
}

/** Cuántos mensajes caben en el presupuesto: `floor(presupuesto / costo)`. */
export function mensajesQueCaben(config: ConfigPresupuesto & { costoMensaje: number; presupuestoMes: number }): number {
  return Math.floor(config.presupuestoMes / config.costoMensaje);
}

/** Lo que se ve del presupuesto (`GET /api/envio-campanas/presupuesto`). */
export interface EstadoPresupuestoCampanas {
  /** Con tarifa y presupuesto: hay alerta y pausa. */
  activo: boolean;
  /** Por qué no hay alerta ni pausa, o por qué no sale nada (`null` si sale). */
  motivo: string | null;
  moneda: string | null;
  costoMensaje: string | null;
  presupuestoMes: string | null;
  /** AAAA-MM del negocio. */
  mes: string;
  /** Envíos de campaña tomados este mes en la cuenta. */
  mensajesMes: number;
  consumo: string | null;
  /** Entero, redondeado hacia abajo. */
  porcentaje: number | null;
  /** El escalón alcanzado: 80 (alerta) o 100 (pausa). */
  alerta: 80 | 100 | null;
  /** No cabe ni un mensaje más este mes: no sale nada. */
  agotado: boolean;
  /** Mensajes que aún caben este mes. */
  restantes: number | null;
}

type Consulta = Pick<BaseDatos, 'query'>;

/** Cuenta los envíos del mes y calcula el escalón. */
export async function leerPresupuesto(db: Consulta, cuentaId: string, config: ConfigPresupuesto | null | undefined, ahora: Date): Promise<EstadoPresupuestoCampanas> {
  const inicioMes = inicioDelMesBogota(ahora);
  const mes = fechaBogota(ahora).slice(0, 7);
  const filas = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM envios_campana WHERE cuenta_id = $1 AND reservado_en >= $2`,
    [cuentaId, inicioMes],
  );
  const mensajesMes = filas.rows[0]?.total ?? 0;
  const base = {
    moneda: config?.moneda ?? null,
    costoMensaje: config?.costoMensaje != null ? deMillonesimas(config.costoMensaje) : null,
    presupuestoMes: config?.presupuestoMes != null ? deMillonesimas(config.presupuestoMes) : null,
    mes,
    mensajesMes,
  };
  if (!presupuestoActivo(config)) {
    return { ...base, activo: false, motivo: PRESUPUESTO_SIN_TARIFA, consumo: null, porcentaje: null, alerta: null, agotado: false, restantes: null };
  }
  const consumo = mensajesMes * config.costoMensaje;
  const caben = mensajesQueCaben(config);
  const agotado = mensajesMes + 1 > caben;
  const alerta: 80 | 100 | null = agotado ? UMBRAL_PAUSA : consumo * 5 >= config.presupuestoMes * 4 ? UMBRAL_ALERTA : null;
  return {
    ...base,
    activo: true,
    motivo: agotado ? PRESUPUESTO_AGOTADO : null,
    consumo: deMillonesimas(consumo),
    porcentaje: Math.floor((consumo * 100) / config.presupuestoMes),
    alerta,
    agotado,
    restantes: Math.max(0, caben - mensajesMes),
  };
}

/**
 * Deja constancia del escalón alcanzado, una vez por mes y escalón (la 80 y,
 * si se llega, la 100): fila en `alertas_presupuesto_campanas` y auditoría.
 * Idempotente: repetirlo no duplica nada. Devuelve los escalones nuevos.
 */
export async function registrarAlertasPresupuesto(
  db: Consulta,
  auditor: Pick<Auditor, 'registrar'>,
  cuentaId: string,
  estado: EstadoPresupuestoCampanas,
  quien: { actorId: string | null; solicitudId: string },
): Promise<number[]> {
  if (!estado.activo || estado.alerta === null) return [];
  const escalones = estado.alerta === UMBRAL_PAUSA ? [UMBRAL_ALERTA, UMBRAL_PAUSA] : [UMBRAL_ALERTA];
  const nuevos: number[] = [];
  for (const umbral of escalones) {
    const id = randomUUID();
    const insertada = await db.query<{ id: string }>(
      `INSERT INTO alertas_presupuesto_campanas (id, cuenta_id, periodo, umbral, mensajes, consumo, presupuesto)
       VALUES ($1, $2, $3::date, $4, $5, $6::numeric, $7::numeric)
       ON CONFLICT (cuenta_id, periodo, umbral) DO NOTHING
       RETURNING id`,
      [id, cuentaId, `${estado.mes}-01`, umbral, estado.mensajesMes, estado.consumo, estado.presupuestoMes],
    );
    if (insertada.rows.length === 0) continue;
    nuevos.push(umbral);
    await auditor.registrar({
      cuentaId,
      actorId: quien.actorId,
      accion: umbral === UMBRAL_PAUSA ? 'campanas_presupuesto_pausa_100' : 'campanas_presupuesto_alerta_80',
      recurso: 'presupuesto_campanas',
      recursoId: id,
      solicitudId: quien.solicitudId,
      despues: {
        mes: estado.mes,
        umbral,
        mensajes: estado.mensajesMes,
        consumo: estado.consumo,
        presupuesto: estado.presupuestoMes,
        moneda: estado.moneda,
      },
    });
  }
  return nuevos;
}

/** Los escalones ya registrados este mes (para la pantalla). */
export async function alertasDelMes(db: Consulta, cuentaId: string, mes: string): Promise<{ umbral: number; en: string }[]> {
  const filas = await db.query<{ umbral: number; creado_en: Date | string }>(
    `SELECT umbral, creado_en FROM alertas_presupuesto_campanas WHERE cuenta_id = $1 AND periodo = $2::date ORDER BY umbral`,
    [cuentaId, `${mes}-01`],
  );
  return filas.rows.map(f => ({ umbral: Number(f.umbral), en: new Date(f.creado_en).toISOString() }));
}
