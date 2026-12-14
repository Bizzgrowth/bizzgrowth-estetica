import { randomUUID } from 'crypto';
import { Body, Controller, HttpCode, Inject, Injectable, Logger, Post, Req, UseGuards } from '@nestjs/common';
import { nombreCortoLinea } from '../../comun/contratos';
import { AdministracionChatwoot, idsTecnicosChatwoot } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Publico } from '../../nucleo/decoradores';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { GuardiaServicio } from '../../nucleo/guardia-servicio';
import { leerBandejasIa } from '../chatwoot-botones/bandejas-ia';
import { fueTomada } from '../chatwoot-botones/tomar-conversacion';
import type { ConversacionDerivada } from './conversaciones-derivadas';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/**
 * Las líneas registradas entran al MISMO reparto que la línea con IA (sin esto, los leads de una línea
 * nueva quedaban sin asesora mientras los de la línea con IA sí la tenían).
 *
 * **Qué reparte a la línea con IA.** No el CRM: Chatwoot, en rueda (`enable_auto_assignment` de la bandeja), entre las personas
 * que son miembros de la bandeja y están «en línea»; Chatwoot decide quién lo está y el
 * CRM copia la asesora de la conversación al lead (`asignacion-desde-chatwoot.ts`). Una línea por QR o una oficial
 * adicional nace en Chatwoot SIN esas personas: al registrarla en el CRM solo entraba como miembro el usuario de
 * lectura del CRM, así que la rueda no tenía a quién darle nada.
 *
 * **Qué se hace (sin regla nueva de reparto).** La línea registrada copia el reparto de la línea de referencia
 * ({@link lineasDeReferencia}: la de IA del CRM; si no hay, las de `CHATWOOT_BANDEJAS_CRM`):
 *  - se suman como miembros las personas de la referencia que faltan (nunca se quita a nadie; las cuentas técnicas no);
 *  - si la referencia reparte sola, la línea también (`enable_auto_assignment`).
 * Desde ahí Chatwoot reparte igual que en la línea con IA, con los mismos interruptores. Lo hace solo al pulsar
 * «Registrar en el CRM» (`CasosConexiones.crmDeLinea`) y, para las que ya estaban registradas, la herramienta de una vez
 * de abajo.
 *
 * **Lo que ya estaba sin persona** (la rueda de Chatwoot solo actúa al abrirse una conversación): {@link repartir}
 * asigna las conversaciones abiertas sin persona de esas líneas. Quien ya tiene asesora no cambia de asesora: su
 * conversación va a la misma (la del lead en el CRM, vinculada en «Asesoras en Chatwoot», o la persona de su última
 * conversación asignada en cualquier línea). El resto, en rueda entre las personas de la línea que están en turno
 * («en línea»), como Chatwoot; con `incluirFueraDeTurno`, entre todas. Primero simula (solo cuenta); aplicar pide el
 * número que dio la simulación y queda en la auditoría (conteos, nunca personas).
 *
 * **Nunca se le quita una conversación a quien ya la tiene.** Justo antes de asignar se vuelve a leer en Chatwoot quién
 * la tiene ({@link puedeMoverAsesora} y `asesoraActual`): si una persona la tomó entre la foto y la asignación, se deja.
 */

/**
 * Si el CRM puede pasar la conversación a la asesora que ya tenía la persona. Sin asesora, sí. Con asesora, solo si se la
 * dio la rueda de Chatwoot y nadie la ha tomado («Tomar el control» o al abrirla) ni le ha escrito. Pura.
 */
export function puedeMoverAsesora(c: Pick<ConversacionDerivada, 'id' | 'asignadaA' | 'asesoras' | 'primeraAsesora'>, tomada: (id: number) => boolean = fueTomada): boolean {
  if (c.asignadaA === null) return true;
  if (c.primeraAsesora !== null || Object.keys(c.asesoras ?? {}).length > 0) return false;
  return !tomada(c.id);
}

/** Las líneas cuyo reparto se copia: las de IA (`CRM_BANDEJAS_IA`) que lee el CRM; si ninguna, `CHATWOOT_BANDEJAS_CRM`. Pura. */
export function lineasDeReferencia(entorno: NodeJS.ProcessEnv = process.env): number[] {
  const crm = (entorno.CHATWOOT_BANDEJAS_CRM ?? '')
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0);
  let ia: number[] = [];
  try {
    ia = (leerBandejasIa(entorno.CRM_BANDEJAS_IA) ?? []).map(Number);
  } catch {
    ia = [];
  }
  const conIa = crm.filter(n => ia.includes(n));
  return [...new Set(conIa.length > 0 ? conIa : crm)].sort((a, b) => a - b);
}

/** Lo que hace falta en una línea para repartir como la referencia. */
export interface PlanLinea {
  bandejaId: number;
  nombre: string;
  /** Reparto automático de Chatwoot antes de tocar nada. */
  repartoAutomatico: boolean;
  /** Se enciende el reparto automático (la referencia lo tiene y la línea no). */
  encenderReparto: boolean;
  /** Personas de la referencia que no eran miembros de la línea. */
  personasQueFaltan: number;
  /** Conversaciones abiertas sin persona en la línea. */
  sinPersona: number;
  /** Van a la asesora que la persona ya tenía. */
  aSuAsesora: number;
  /** Van en rueda. */
  enRueda: number;
  /** El lead tiene asesora en el CRM sin vínculo con Chatwoot: no se toca. */
  conAsesoraSinVinculo: number;
  /** Nadie a quien dársela (ninguna persona en turno en la línea). */
  sinQuien: number;
}

export interface ResultadoReparto {
  estado: 'simulado' | 'aplicado' | 'sin_chatwoot' | 'sin_lectura' | 'sin_referencia' | 'cambio';
  referencia: number[];
  lineas: PlanLinea[];
  /** Conversaciones a asignar (la suma de `aSuAsesora` y `enRueda`). */
  asignables: number;
  asignadas: number;
  fallidas: number;
  /** Al aplicar: las que una persona ya había tomado entre la simulación y la asignación (no se tocaron). */
  yaTenian?: number;
  mensaje: string;
}

export interface OpcionesReparto {
  aplicar?: boolean;
  /** Al aplicar: las asignables que dio la simulación (si cambió, no se toca nada). */
  esperados?: number;
  incluirFueraDeTurno?: boolean;
  /** Solo esta línea. */
  bandejaId?: number;
}

type PuertoChatwoot = Pick<
  AdministracionChatwoot,
  'configurada' | 'agentes' | 'bandejasConReparto' | 'miembrosBandeja' | 'agregarMiembrosBandeja' | 'activarRepartoBandeja' | 'asignarConversacion'
> &
  Partial<Pick<AdministracionChatwoot, 'asesoraActual'>>;
type PuertoLectura = Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'bandejasQr' | 'bandejasOficiales' | 'nombreBandeja'>;

interface Personas {
  /** Personas de la cuenta de Chatwoot (sin las técnicas), con si están en línea. */
  todas: Map<number, { enLinea: boolean }>;
  repartoPorBandeja: Map<number, boolean>;
  miembros: Map<number, number[]>;
}

@Injectable()
export class RepartoLineas {
  private readonly log = new Logger('RepartoLineas');

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(SincronizadorChatwoot) private readonly lectura: PuertoLectura,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoChatwoot,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  /** Las líneas registradas que no son de referencia ni fijas: las por QR y las oficiales adicionales que lee el CRM. */
  lineasRegistradas(): number[] {
    const referencia = new Set(lineasDeReferencia());
    return [...new Set([...this.lectura.bandejasQr(), ...this.lectura.bandejasOficiales()])].filter(id => !referencia.has(id)).sort((a, b) => a - b);
  }

  /**
   * Al registrar una línea: la deja con las personas y el reparto de la referencia. Devuelve el plan aplicado.
   * Lanza si Chatwoot falla (quien llama decide: el registro de la línea no se deshace por esto).
   */
  async igualarLinea(bandejaId: number, cuentaId: string | null, actorId: string | null): Promise<PlanLinea | null> {
    if (!this.chatwoot.configurada()) return null;
    const referencia = lineasDeReferencia();
    if (referencia.length === 0 || referencia.includes(bandejaId)) return null;
    const personas = await this.personas([...referencia, bandejaId]);
    const plan = this.planMiembros(bandejaId, referencia, personas);
    await this.aplicarMiembros(plan.plan, plan.sumar);
    if (cuentaId) {
      await this.auditor.registrar({
        cuentaId,
        actorId,
        accion: 'linea_reparto_igualado',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: { bandeja: String(bandejaId), referencia: referencia.map(String), personasSumadas: plan.plan.personasQueFaltan, repartoEncendido: plan.plan.encenderReparto },
      });
    }
    return plan.plan;
  }

  /** La herramienta de una vez (ver la cabecera). Sin `aplicar`, solo cuenta. */
  async repartir(opciones: OpcionesReparto = {}): Promise<ResultadoReparto> {
    const referencia = lineasDeReferencia();
    const vacio = (estado: ResultadoReparto['estado'], mensaje: string): ResultadoReparto => ({
      estado,
      referencia,
      lineas: [],
      asignables: 0,
      asignadas: 0,
      fallidas: 0,
      mensaje,
    });
    if (!this.chatwoot.configurada()) return vacio('sin_chatwoot', 'Chatwoot no está conectado al CRM.');
    if (!this.lectura.estado().disponible) return vacio('sin_lectura', 'El CRM todavía no terminó de leer Chatwoot; vuelve a intentarlo en unos minutos.');
    if (referencia.length === 0) return vacio('sin_referencia', 'Sin CHATWOOT_BANDEJAS_CRM no hay línea de referencia.');
    let lineas = this.lineasRegistradas();
    if (opciones.bandejaId !== undefined) {
      if (!lineas.includes(opciones.bandejaId)) throw new ErrorNoEncontrado('Esa línea no está registrada en el CRM (o es la de referencia).');
      lineas = [opciones.bandejaId];
    }
    const cuentaId = await this.cuentaActiva();
    const personas = await this.personas([...referencia, ...lineas]);
    const todas = this.lectura.todas();
    const preferidas = cuentaId ? await this.asesorasDeLeads(cuentaId, todas) : { porHash: new Map<string, number | 'sin_vinculo'>(), porFicha: new Map<string, number | 'sin_vinculo'>() };

    const planes: { plan: PlanLinea; sumar: number[]; asignaciones: { conversacion: number; usuario: number }[] }[] = [];
    for (const bandejaId of lineas) {
      const { plan, sumar, candidatas } = this.planMiembros(bandejaId, referencia, personas);
      const enTurno = candidatas.filter(id => opciones.incluirFueraDeTurno || personas.todas.get(id)?.enLinea === true);
      const carga = new Map(enTurno.map(id => [id, 0]));
      const asignaciones: { conversacion: number; usuario: number }[] = [];
      const sin = todas
        .filter(c => c.bandejaId === bandejaId && c.estado === 'open' && c.asignadaA === null)
        .sort((a, b) => (a.ultimoEntrante ?? a.ultimaActividad) - (b.ultimoEntrante ?? b.ultimaActividad) || a.id - b.id);
      plan.sinPersona = sin.length;
      for (const c of sin) {
        const suya = this.asesoraPreferida(c, todas, preferidas, personas);
        if (suya === 'sin_vinculo') {
          plan.conAsesoraSinVinculo += 1;
          continue;
        }
        if (suya !== null) {
          asignaciones.push({ conversacion: c.id, usuario: suya });
          plan.aSuAsesora += 1;
          continue;
        }
        // En rueda: a quien menos lleva en esta vuelta (y el id, para que sea estable).
        const elegida = [...carga].sort((a, b) => a[1] - b[1] || a[0] - b[0])[0];
        if (!elegida) {
          plan.sinQuien += 1;
          continue;
        }
        carga.set(elegida[0], elegida[1] + 1);
        asignaciones.push({ conversacion: c.id, usuario: elegida[0] });
        plan.enRueda += 1;
      }
      planes.push({ plan, sumar, asignaciones });
    }
    const asignables = planes.reduce((n, p) => n + p.asignaciones.length, 0);
    const resultado: ResultadoReparto = {
      estado: 'simulado',
      referencia,
      lineas: planes.map(p => p.plan),
      asignables,
      asignadas: 0,
      fallidas: 0,
      mensaje: `Simulación: ${asignables} conversaciones se asignarían. Para aplicar, repite con aplicar=true y esperados=${asignables}.`,
    };
    if (!opciones.aplicar) return resultado;
    if (opciones.esperados !== asignables) {
      return { ...resultado, estado: 'cambio', mensaje: `Se esperaban ${opciones.esperados ?? 'sin número'} y ahora son ${asignables}: algo cambió. No se tocó nada; vuelve a simular.` };
    }
    for (const p of planes) {
      await this.aplicarMiembros(p.plan, p.sumar);
      for (const a of p.asignaciones) {
        try {
          if (this.chatwoot.asesoraActual && (await this.chatwoot.asesoraActual(a.conversacion)) !== null) {
            resultado.yaTenian = (resultado.yaTenian ?? 0) + 1;
            continue;
          }
          await this.chatwoot.asignarConversacion(a.conversacion, a.usuario);
          resultado.asignadas += 1;
        } catch (e) {
          resultado.fallidas += 1;
          this.log.warn(`No se pudo asignar la conversación ${a.conversacion}: ${(e as Error).message.slice(0, 160)}`);
        }
      }
    }
    resultado.estado = 'aplicado';
    resultado.mensaje = `Hecho: ${resultado.asignadas} conversaciones asignadas, ${resultado.fallidas} fallidas${resultado.yaTenian ? `, ${resultado.yaTenian} ya tenían asesora (no se tocaron)` : ''}.`;
    if (cuentaId) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'lineas_reparto_una_vez',
        recurso: 'linea_whatsapp',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: {
          referencia: referencia.map(String),
          lineas: resultado.lineas.map(l => ({ bandeja: String(l.bandejaId), personasSumadas: l.personasQueFaltan, repartoEncendido: l.encenderReparto, aSuAsesora: l.aSuAsesora, enRueda: l.enRueda })),
          asignadas: resultado.asignadas,
          fallidas: resultado.fallidas,
          incluirFueraDeTurno: opciones.incluirFueraDeTurno === true,
        },
      });
    }
    this.log.log(resultado.mensaje);
    return resultado;
  }

  /**
   * Lo de cada día (lo llama el alta desde Chatwoot con una conversación nueva de una línea registrada de alguien que ya
   * era lead): si su lead tiene asesora en el CRM, vinculada a Chatwoot, la conversación va a ella aunque la rueda la
   * haya dado a otra persona. Así quien ya tiene asesora no cambia de asesora por escribir por otra línea. Pero si una
   * persona ya la tomó o le escribió, se queda con ella ({@link puedeMoverAsesora}); y si alguien la cambió después de la
   * foto (lo dice Chatwoot ahora), tampoco se toca. Devuelve si la asignó.
   */
  async aSuAsesora(cuentaId: string, c: ConversacionDerivada): Promise<boolean> {
    const preferidas = await this.asesorasDeLeads(cuentaId, [c]);
    const suya = (c.identidadHash ? preferidas.porHash.get(c.identidadHash) : undefined) ?? (c.ficha?.tipo === 'lead' ? preferidas.porFicha.get(c.ficha.id.toLowerCase()) : undefined);
    if (suya === undefined || suya === 'sin_vinculo' || suya === c.asignadaA) return false;
    if (!puedeMoverAsesora(c)) return false;
    if (this.chatwoot.asesoraActual) {
      const actual = await this.chatwoot.asesoraActual(c.id);
      if (actual !== null && (actual.id !== c.asignadaA || actual.id === suya)) return false;
    }
    await this.chatwoot.asignarConversacion(c.id, suya);
    return true;
  }

  /**
   * La persona del equipo a la que va una conversación de alguien que ya tiene asesora: la del lead en el CRM (si está
   * vinculada a Chatwoot), o la de su última conversación asignada en cualquier línea. `'sin_vinculo'`: el lead tiene
   * asesora en el CRM pero sin usuario de Chatwoot (no se toca). `null`: no tiene; va en rueda.
   */
  asesoraPreferida(
    c: ConversacionDerivada,
    todas: readonly ConversacionDerivada[],
    preferidas: { porHash: ReadonlyMap<string, number | 'sin_vinculo'>; porFicha: ReadonlyMap<string, number | 'sin_vinculo'> },
    personas?: Pick<Personas, 'todas'>,
  ): number | 'sin_vinculo' | null {
    const delLead = (c.identidadHash ? preferidas.porHash.get(c.identidadHash) : undefined) ?? (c.ficha?.tipo === 'lead' ? preferidas.porFicha.get(c.ficha.id.toLowerCase()) : undefined);
    if (delLead !== undefined) return delLead;
    if (!c.identidadHash) return null;
    let ultima: ConversacionDerivada | null = null;
    for (const otra of todas) {
      if (otra.id === c.id || otra.identidadHash !== c.identidadHash || otra.asignadaA === null) continue;
      if (personas && !personas.todas.has(otra.asignadaA)) continue;
      if (!ultima || otra.ultimaActividad > ultima.ultimaActividad) ultima = otra;
    }
    return ultima?.asignadaA ?? null;
  }

  /** Lead (por hash y por ficha) → usuario de Chatwoot de su asesora en el CRM, o `'sin_vinculo'`. Una consulta. */
  async asesorasDeLeads(
    cuentaId: string,
    convs: readonly ConversacionDerivada[],
  ): Promise<{ porHash: Map<string, number | 'sin_vinculo'>; porFicha: Map<string, number | 'sin_vinculo'> }> {
    const hashes = [...new Set(convs.map(c => c.identidadHash).filter((h): h is string => !!h))];
    const fichas = [...new Set(convs.filter(c => c.ficha?.tipo === 'lead').map(c => c.ficha!.id.toLowerCase()))];
    const porHash = new Map<string, number | 'sin_vinculo'>();
    const porFicha = new Map<string, number | 'sin_vinculo'>();
    if (hashes.length === 0 && fichas.length === 0) return { porHash, porFicha };
    const filas = await this.db.query<{ id: string; telefono_hash: string | null; chatwoot_user_id: number | string | null }>(
      `SELECT l.id, l.telefono_hash, uc.chatwoot_user_id
       FROM leads l
       LEFT JOIN usuarios_chatwoot uc ON uc.cuenta_id = l.cuenta_id AND uc.usuario_id = l.asignado_a
       WHERE l.cuenta_id = $1 AND l.asignado_a IS NOT NULL AND l.cliente_id IS NULL
         AND (l.telefono_hash = ANY($2::text[]) OR l.id::text = ANY($3::text[]))`,
      [cuentaId, hashes, fichas],
    );
    for (const f of filas.rows) {
      const valor = f.chatwoot_user_id === null ? ('sin_vinculo' as const) : Number(f.chatwoot_user_id);
      if (f.telefono_hash) porHash.set(f.telefono_hash, valor);
      porFicha.set(f.id.toLowerCase(), valor);
    }
    return { porHash, porFicha };
  }

  /** Personas (sin las técnicas), el reparto y los miembros de unas bandejas, leídos ahora de Chatwoot. */
  private async personas(bandejas: readonly number[]): Promise<Personas> {
    const tecnicos = idsTecnicosChatwoot();
    const [agentes, conReparto] = await Promise.all([this.chatwoot.agentes(), this.chatwoot.bandejasConReparto()]);
    const todas = new Map(agentes.filter(a => !a.tecnico && !tecnicos.has(a.id)).map(a => [a.id, { enLinea: a.disponibilidad === 'online' }]));
    const miembros = new Map<number, number[]>();
    for (const id of new Set(bandejas)) miembros.set(id, await this.chatwoot.miembrosBandeja(id));
    return { todas, repartoPorBandeja: new Map(conReparto.map(b => [b.id, b.repartoAutomatico])), miembros };
  }

  /** Qué le falta a la línea frente a la referencia, y quiénes repartirían en ella (personas de la línea tras sumarlas). */
  private planMiembros(bandejaId: number, referencia: readonly number[], p: Personas): { plan: PlanLinea; sumar: number[]; candidatas: number[] } {
    const deReferencia = new Set(referencia.flatMap(id => p.miembros.get(id) ?? []).filter(id => p.todas.has(id)));
    const actuales = new Set((p.miembros.get(bandejaId) ?? []).filter(id => p.todas.has(id)));
    const sumar = [...deReferencia].filter(id => !actuales.has(id)).sort((a, b) => a - b);
    const repartoAutomatico = p.repartoPorBandeja.get(bandejaId) === true;
    const referenciaReparte = referencia.some(id => p.repartoPorBandeja.get(id) === true);
    const plan: PlanLinea = {
      bandejaId,
      nombre: nombreCortoLinea(this.lectura.nombreBandeja(bandejaId)),
      repartoAutomatico,
      encenderReparto: referenciaReparte && !repartoAutomatico,
      personasQueFaltan: sumar.length,
      sinPersona: 0,
      aSuAsesora: 0,
      enRueda: 0,
      conAsesoraSinVinculo: 0,
      sinQuien: 0,
    };
    return { plan, sumar, candidatas: [...new Set([...actuales, ...sumar])].sort((a, b) => a - b) };
  }

  private async aplicarMiembros(plan: PlanLinea, sumar: readonly number[]): Promise<void> {
    if (sumar.length > 0) await this.chatwoot.agregarMiembrosBandeja(plan.bandejaId, sumar);
    if (plan.encenderReparto) await this.chatwoot.activarRepartoBandeja(plan.bandejaId);
  }

  private async cuentaActiva(): Promise<string | null> {
    const r = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    return r.rows[0]?.id ?? null;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * La herramienta de una vez para el coordinador: `POST /api/interno/lineas/repartir`. Solo desde dentro del contenedor
 * de la API (127.0.0.1, como el respaldo) y con el token de servicio del CRM (`AGENTE_TOKEN_SERVICIO`, que el proceso
 * lee de su propio entorno). Cuerpo: `{ "aplicar": false }` simula; `{ "aplicar": true, "esperados": N }` aplica.
 * Opcionales: `"bandejaId"` (una sola línea) e `"incluirFueraDeTurno": true` (también a quien no está en turno).
 */
@Controller('interno/lineas')
@Publico()
@UseGuards(GuardiaServicio)
export class ControladorRepartoLineas {
  constructor(@Inject(RepartoLineas) private readonly reparto: RepartoLineas) {}

  @Post('repartir')
  @HttpCode(200)
  repartir(@Req() peticion: { socket?: { remoteAddress?: string } }, @Body() cuerpo: unknown) {
    if (!LOOPBACK.has(peticion.socket?.remoteAddress ?? '')) throw new ErrorNoEncontrado('No existe.');
    return this.reparto.repartir(leerOpciones(cuerpo));
  }
}

/** El cuerpo de la herramienta, validado. Pura. */
export function leerOpciones(cuerpo: unknown): OpcionesReparto {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  const detalles: { campo: string; mensaje: string }[] = [];
  const opciones: OpcionesReparto = {};
  if (c['aplicar'] !== undefined) {
    if (typeof c['aplicar'] !== 'boolean') detalles.push({ campo: 'aplicar', mensaje: 'true o false.' });
    else opciones.aplicar = c['aplicar'];
  }
  if (c['incluirFueraDeTurno'] !== undefined) {
    if (typeof c['incluirFueraDeTurno'] !== 'boolean') detalles.push({ campo: 'incluirFueraDeTurno', mensaje: 'true o false.' });
    else opciones.incluirFueraDeTurno = c['incluirFueraDeTurno'];
  }
  for (const campo of ['esperados', 'bandejaId'] as const) {
    const v = c[campo];
    if (v === undefined) continue;
    if (!Number.isSafeInteger(v) || (v as number) < 0) detalles.push({ campo, mensaje: 'Un número entero.' });
    else opciones[campo] = v as number;
  }
  if (opciones.aplicar && opciones.esperados === undefined) detalles.push({ campo: 'esperados', mensaje: 'Al aplicar, el número que dio la simulación.' });
  if (detalles.length > 0) throw new ErrorValidacion('Revisa las opciones del reparto.', detalles);
  return opciones;
}
