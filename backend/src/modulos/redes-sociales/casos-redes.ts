import { inicioDiaEnZona, diaEnZona } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import {
  NOMBRE_RED,
  REDES_SOCIALES,
  TEXTO_MOTIVO_OMITIDO,
  decidirRespuesta,
  esperaAlAzar,
  reglaQueAplica,
  resultadoDeRegla,
  siguienteVariante,
  validarEntradaInterruptorRed,
  validarEntradaRegla,
  validarEntradaSimulador,
  type AccionComentario,
  type BandejaRedSocial,
  type CuentaParaReglas,
  type EntradaReglaPalabraClave,
  type EstadoRedesSociales,
  type MotivoOmitido,
  type PublicacionRed,
  type RedSocial,
  type RegistroComentario,
  type ReglaPalabraClave,
  type ResultadoSimulador,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { cambiarLinea, estadoDeLinea, type CuentaChatwoot } from '../chatwoot-botones/interruptores';
import { bandejasRedesConIa, identidadDeRed, redesDmEncendido } from '../crm/bandejas-redes';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { AlmacenAppMeta } from './app-meta';
import { comentariosDelAviso, type ComentarioRecibido } from './aviso-meta';
import type { PuertoGraph } from './cliente-graph';
import { botDeRedes, configMeta, faltaParaComentarios, modoComentarios } from './entorno-redes';
import { AlmacenPaginaMeta } from './pagina-meta';

export const PUERTO_GRAPH = Symbol('PUERTO_GRAPH');
/** El entorno que leen los casos (las pruebas pasan el suyo). */
export const ENTORNO_REDES = Symbol('ENTORNO_REDES');

/** Filas del registro que ve la pantalla. */
export const REGISTRO_EN_PANTALLA = 50;
/** Cada cuánto se miran las respuestas programadas que ya tocan. */
export const VUELTA_PROGRAMADAS_MS = 15_000;
/** Cuántas respuestas programadas se envían por vuelta, como mucho. */
const PROGRAMADAS_POR_VUELTA = 10;
/** El comienzo del día de hoy en la zona del negocio (el «día» del tope diario y de «una por persona»). Pura. */
export function inicioDelDiaBogota(ahora: number): Date {
  return inicioDiaEnZona(diaEnZona(ahora));
}

type FilaRegla = {
  id: string;
  nombre: string;
  redes: string[];
  cuentas: string[];
  palabras: string[];
  publicaciones: string[];
  exclusiones: string[];
  respuestas_publicas: string[];
  mensajes_privados: string[];
  porcentaje: number;
  tope_diario: number;
  espera_minima: number;
  espera_maxima: number;
  una_por_persona: boolean;
  activa: boolean;
  orden: number;
  ultima_publica: number | null;
  ultima_privada: number | null;
  actualizado_en: Date | string;
  por: string | null;
  hoy: number;
};

/** Una regla con lo que sabe el motor (qué versión salió la última vez). */
type ReglaInterna = ReglaPalabraClave & { ultimaPublica: number | null; ultimaPrivada: number | null };

/** Lo que se respondió hoy: cuenta para el tope y para «una por persona» (lo hecho, lo que espera y lo que está saliendo). */
const CUENTA_COMO_RESPONDIDO = `(accion IN ('respondido', 'programado') OR (accion = 'pendiente' AND regla_id IS NOT NULL))`;

/**
 * (lista única fila 68, M3): «Instagram y Facebook», lo que el negocio decide en el CRM.
 *
 *  · `leer` / `interruptor` / reglas (panel del CRM, `conexiones:administrar` desde la 140, lo exige la guardia en cada ruta).
 *  · La IA en los mensajes directos de una red = el asistente conectado a TODAS sus bandejas de Chatwoot
 *    (`set_agent_bot`, lo mismo que «IA de WhatsApp» para la línea con IA, `chatwoot-botones/interruptores.ts`); el estado se
 *    mide en Chatwoot, nunca se recuerda. Encender solo donde el equipo técnico la dejó lista: `CRM_REDES_DM=encendido`
 * y la bandeja en `CRM_BANDEJAS_IA` (y en `AGENTE_BANDEJAS` del agente). Apagar, siempre: al apagar, las
 *    conversaciones pendientes pasan a las personas, como en la línea con IA.
 *  · Los comentarios: `procesarAviso` (sin sesión: lo llama el receptor del webhook de Meta después de la firma).
 *    Nunca IA: solo los textos de una regla. Sin el texto del comentario en la base.
 *
 * las reglas no responden el 100 %. Al llegar el comentario se decide (tope del día, una por
 * persona y porcentaje, `decidirRespuesta`), se elige la versión que toca (`siguienteVariante`) y se programa la respuesta
 * con la espera al azar de la regla, separada de la anterior de esa misma regla. Una vuelta cada 15 s envía las que ya
 * tocan (`procesarProgramados`), con la clave de la página dueña del comentario. Si se reinicia el CRM, las programadas
 * siguen en la base y salen en la vuelta siguiente. El simulador (`simular`) usa las mismas funciones sin enviar nada.
 */
@Injectable()
export class CasosRedes implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('RedesSociales');
  private enCurso: Promise<unknown> = Promise.resolve();
  private vuelta: ReturnType<typeof setInterval> | null = null;
  /** El azar del porcentaje y de la espera (las pruebas ponen el suyo). */
  azar: () => number = Math.random;
  /** La hora (las pruebas ponen la suya). */
  reloj: () => number = Date.now;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar'> & Partial<Pick<Cifrador, 'descifrar'>>,
    @Inject(PUERTO_GRAPH) private readonly graph: PuertoGraph,
    @Optional() @Inject(Configuracion) private readonly configuracion?: Pick<Configuracion, 'chatwoot'> | null,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'bandejasRedesAlDia' | 'bandejasDeLaCuenta'> | null,
    @Optional() @Inject(ENTORNO_REDES) private readonly entorno: NodeJS.ProcessEnv = process.env,
    // la página que conectó el negocio en «Conexiones»; sin él (pruebas), solo el `.env`.
    @Optional() @Inject(AlmacenPaginaMeta) private readonly pagina?: (Pick<AlmacenPaginaMeta, 'actual'> & Partial<Pick<AlmacenPaginaMeta, 'deCuentaRed' | 'vistas' | 'bandejas'>>) | null,
    // la aplicación de Meta que pegó el negocio en «Conexiones»; sin él, el `.env`.
    @Optional() @Inject(AlmacenAppMeta) private readonly app?: Pick<AlmacenAppMeta, 'actual'> | null,
  ) {}

  onModuleInit(): void {
    if (modoComentarios(this.entorno) !== 'encendido') return;
    this.vuelta = setInterval(() => {
      this.enCurso = this.enCurso
        .then(() => this.procesarProgramados())
        .catch((e: unknown) => this.log.warn(`No se pudieron enviar las respuestas programadas: ${String((e as Error)?.message ?? e).slice(0, 200)}`));
    }, VUELTA_PROGRAMADAS_MS);
    this.vuelta.unref?.();
  }

  onModuleDestroy(): void {
    if (this.vuelta) clearInterval(this.vuelta);
    this.vuelta = null;
  }

  /** Lo que usa el CRM para hablar con Meta: la página dueña de esa cuenta (o la primera), y la app de «Conexiones». */
  private meta(cuentaRed?: string | null) {
    const pagina = (cuentaRed && this.pagina?.deCuentaRed?.(cuentaRed)) || this.pagina?.actual() || null;
    return configMeta(this.entorno, pagina, this.app?.actual() ?? null);
  }

  private cuentaChatwoot(): CuentaChatwoot | null {
    const c = this.configuracion?.chatwoot;
    return c ? { baseUrl: c.url, accountId: c.cuentaId, token: c.token } : null;
  }

  /** Las bandejas de cada red en Chatwoot (con su nombre). Sin Chatwoot o sin lectura: ninguna. */
  private async bandejas(): Promise<{ id: number; nombre: string; red: RedSocial }[]> {
    if (!this.sincronizador) return [];
    let mapa: ReadonlyMap<number, RedSocial>;
    try {
      mapa = await this.sincronizador.bandejasRedesAlDia();
    } catch {
      return [];
    }
    const nombres = new Map(this.sincronizador.bandejasDeLaCuenta().map((b) => [b.id, b.name]));
    return [...mapa.entries()].sort(([a], [b]) => a - b).map(([id, red]) => ({ id, red, nombre: nombres.get(id) ?? `${NOMBRE_RED[red]} ${id}` }));
  }

  /** Las bandejas que el equipo técnico dejó listas para la IA (`CRM_BANDEJAS_IA`); sin la variable, ninguna (cerrado). */
  private permitidas(): ReadonlySet<number> {
    return bandejasRedesConIa(this.entorno);
  }

  async leer(contexto: Contexto): Promise<EstadoRedesSociales> {
    return this.estado(exigirCuenta(contexto));
  }

  /** Las bandejas de las redes con la IA medida en Chatwoot. */
  private async bandejasMedidas(): Promise<(BandejaRedSocial & { red: RedSocial })[]> {
    const cuenta = this.cuentaChatwoot();
    const bot = botDeRedes(this.entorno);
    const permitidas = this.permitidas();
    const todas = await this.bandejas();
    return Promise.all(
      todas.map(async (b) => {
        let iaEncendida: boolean | null = null;
        if (cuenta && bot) {
          iaEncendida = await estadoDeLinea(cuenta, { bandeja: String(b.id), botId: bot.botId, nombre: b.nombre }).then(
            (e) => e.encendido,
            () => null,
          );
        }
        return { id: b.id, nombre: b.nombre, red: b.red, iaPermitida: permitidas.has(b.id), iaEncendida };
      }),
    );
  }

  private async estado(cuentaId: string): Promise<EstadoRedesSociales> {
    const cuenta = this.cuentaChatwoot();
    const bot = botDeRedes(this.entorno);
    const meta = this.meta();
    const ajustes = await this.ajustes(cuentaId);
    const medidas = await this.bandejasMedidas();
    return {
      redes: REDES_SOCIALES.map((red) => {
        const propias = medidas.filter((b) => b.red === red).map(({ red: _r, ...b }) => b);
        const falta = faltaParaComentarios(red, meta);
        return {
          red,
          mensajes: { estado: propias.length ? 'conectada' : 'sin_conectar', bandejas: propias, entranAlCrm: redesDmEncendido(this.entorno) },
          comentarios: { estado: falta.length ? 'sin_conectar' : 'listos', falta, activos: red === 'instagram' ? ajustes.instagram : ajustes.facebook },
        };
      }),
      tope: { mensajes: redesDmEncendido(this.entorno), comentarios: modoComentarios(this.entorno) },
      reglas: (await this.reglas(cuentaId)).map(({ ultimaPublica: _p, ultimaPrivada: _q, ...r }) => r),
      cuentas: await this.cuentasParaReglas(cuentaId),
      registro: await this.registro(cuentaId),
      puedeCambiarIa: cuenta !== null && bot !== null,
      actualizado: ajustes.en ? { por: ajustes.por, en: ajustes.en } : null,
    };
  }

  /** las cuentas que puede elegir una regla: cada página conectada y, si la tiene, su Instagram. */
  private async cuentasParaReglas(cuentaId: string): Promise<CuentaParaReglas[]> {
    if (!this.pagina?.vistas) return [];
    const vistas = await this.pagina.vistas(cuentaId);
    return vistas.flatMap((p): CuentaParaReglas[] => [
      { id: p.paginaId, red: 'facebook', nombre: p.paginaNombre, paginaId: p.paginaId },
      ...(p.instagramId ? [{ id: p.instagramId, red: 'instagram' as const, nombre: p.instagramUsuario ? `@${p.instagramUsuario}` : `Instagram de ${p.paginaNombre}`, paginaId: p.paginaId }] : []),
    ]);
  }

  private async ajustes(cuentaId: string): Promise<{ instagram: boolean; facebook: boolean; por: string | null; en: string | null }> {
    const r = await this.db.query<{ comentarios_instagram: boolean; comentarios_facebook: boolean; por: string | null; en: Date | string }>(
      `SELECT a.comentarios_instagram, a.comentarios_facebook, u.nombre_completo AS por, a.actualizado_en AS en
         FROM redes_sociales_ajustes a LEFT JOIN usuarios u ON u.id = a.actualizado_por WHERE a.cuenta_id = $1`,
      [cuentaId],
    );
    const f = r.rows[0];
    return f
      ? { instagram: f.comentarios_instagram, facebook: f.comentarios_facebook, por: f.por, en: new Date(f.en).toISOString() }
      : { instagram: false, facebook: false, por: null, en: null };
  }

  private async reglas(cuentaId: string): Promise<ReglaInterna[]> {
    const r = await this.db.query<FilaRegla>(
      `SELECT g.id, g.nombre, g.redes, g.cuentas, g.palabras, g.publicaciones, g.exclusiones, g.respuestas_publicas, g.mensajes_privados,
              g.porcentaje, g.tope_diario, g.espera_minima, g.espera_maxima, g.una_por_persona, g.activa, g.orden,
              g.ultima_publica, g.ultima_privada, g.actualizado_en, u.nombre_completo AS por,
              (SELECT count(*)::int FROM redes_comentarios c
                WHERE c.cuenta_id = g.cuenta_id AND c.regla_id = g.id AND c.recibido_en >= $2 AND ${CUENTA_COMO_RESPONDIDO}) AS hoy
         FROM redes_reglas g LEFT JOIN usuarios u ON u.id = g.actualizado_por
        WHERE g.cuenta_id = $1 ORDER BY g.orden, g.creado_en, g.id`,
      [cuentaId, inicioDelDiaBogota(this.reloj())],
    );
    return r.rows.map((f) => ({
      id: f.id,
      nombre: f.nombre,
      redes: f.redes.filter((x): x is RedSocial => x === 'instagram' || x === 'facebook'),
      cuentas: f.cuentas,
      palabras: f.palabras,
      publicaciones: f.publicaciones,
      exclusiones: f.exclusiones,
      respuestasPublicas: f.respuestas_publicas,
      mensajesPrivados: f.mensajes_privados,
      porcentaje: Number(f.porcentaje),
      topeDiario: Number(f.tope_diario),
      esperaMinima: Number(f.espera_minima),
      esperaMaxima: Number(f.espera_maxima),
      unaPorPersona: f.una_por_persona,
      activa: f.activa,
      orden: f.orden,
      actualizadoEn: new Date(f.actualizado_en).toISOString(),
      actualizadoPor: f.por,
      respondidasHoy: Number(f.hoy),
      ultimaPublica: f.ultima_publica === null ? null : Number(f.ultima_publica),
      ultimaPrivada: f.ultima_privada === null ? null : Number(f.ultima_privada),
    }));
  }

  private async registro(cuentaId: string): Promise<RegistroComentario[]> {
    const r = await this.db.query<{
      id: string;
      red: RedSocial;
      recibido_en: Date | string;
      accion: AccionComentario | 'pendiente';
      regla_nombre: string | null;
      palabra: string | null;
      publica: boolean;
      privada: boolean;
      error: string | null;
      lead_id: string | null;
      motivo: MotivoOmitido | null;
      cuenta_red: string | null;
      programado_para: Date | string | null;
    }>(
      `SELECT id, red, recibido_en, accion, regla_nombre, palabra, publica, privada, error, lead_id, motivo, cuenta_red, programado_para
         FROM redes_comentarios WHERE cuenta_id = $1 ORDER BY recibido_en DESC, id LIMIT ${REGISTRO_EN_PANTALLA}`,
      [cuentaId],
    );
    return r.rows.map((f) => ({
      id: f.id,
      red: f.red,
      recibidoEn: new Date(f.recibido_en).toISOString(),
      // Una fila «pendiente» es una que se está procesando o que se cortó a medias: se enseña como fallo.
      accion: f.accion === 'pendiente' ? 'fallo' : f.accion,
      regla: f.regla_nombre,
      palabra: f.palabra,
      publica: f.publica,
      privada: f.privada,
      error: f.accion === 'pendiente' ? 'No terminó de procesarse.' : f.error,
      leadId: f.lead_id,
      motivo: f.motivo,
      cuenta: f.cuenta_red,
      programadoPara: f.programado_para ? new Date(f.programado_para).toISOString() : null,
    }));
  }

  /** `PUT /api/redes-sociales/interruptores`. */
  async interruptor(contexto: Contexto, cuerpo: unknown): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaInterruptorRed(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el interruptor.', detalles);
    if (valor.que === 'comentarios') {
      const antes = await this.ajustes(cuentaId);
      if (valor.encendido && faltaParaComentarios(valor.red, this.meta()).length) {
        throw new ErrorConflicto(`Aún no se pueden encender los comentarios de ${NOMBRE_RED[valor.red]}: falta la conexión con Meta.`);
      }
      const columna = valor.red === 'instagram' ? 'comentarios_instagram' : 'comentarios_facebook';
      await this.db.query(
        `INSERT INTO redes_sociales_ajustes (cuenta_id, ${columna}, actualizado_por, actualizado_en) VALUES ($1, $2, $3, now())
         ON CONFLICT (cuenta_id) DO UPDATE SET ${columna} = EXCLUDED.${columna}, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [cuentaId, valor.encendido, contexto.actor.id],
      );
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: valor.encendido ? 'redes_comentarios_encendidos' : 'redes_comentarios_apagados',
        recurso: 'redes_sociales',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: { red: valor.red, activos: valor.red === 'instagram' ? antes.instagram : antes.facebook },
        despues: { red: valor.red, activos: valor.encendido },
      });
      return this.estado(cuentaId);
    }

    // La IA en los mensajes directos: el asistente en todas las bandejas de esa red.
    const cuenta = this.cuentaChatwoot();
    const bot = botDeRedes(this.entorno);
    if (!cuenta || !bot) throw new ErrorConflicto('No podemos cambiar la IA en Chatwoot: la IA no está conectada a Chatwoot.');
    const deLaRed = (await this.bandejas()).filter((b) => b.red === valor.red);
    if (deLaRed.length === 0) throw new ErrorConflicto(`${NOMBRE_RED[valor.red]} aún no está conectado a Chatwoot. Conéctalo en «Conexiones».`);
    const permitidas = this.permitidas();
    const aCambiar = valor.encendido ? deLaRed.filter((b) => permitidas.has(b.id)) : deLaRed;
    if (aCambiar.length === 0) throw new ErrorConflicto(`La IA no está habilitada para ${NOMBRE_RED[valor.red]} en este servidor.`);
    const hechos: { bandeja: number; encendido: boolean; abiertas: number }[] = [];
    for (const b of aCambiar) {
      try {
        const r = await cambiarLinea(cuenta, { bandeja: String(b.id), botId: bot.botId, nombre: b.nombre, ...(bot.equipo ? { equipo: bot.equipo } : {}) }, valor.encendido);
        hechos.push({ bandeja: b.id, encendido: r.encendido, abiertas: r.abiertas });
      } catch (e) {
        await this.auditarIa(contexto, cuentaId, valor.red, valor.encendido, hechos, (e as Error).message);
        throw new ErrorChatwootNoDisponible(`No pudimos cambiar la IA en Chatwoot: ${(e as Error).message}`);
      }
    }
    await this.auditarIa(contexto, cuentaId, valor.red, valor.encendido, hechos, null);
    this.log.log(`IA de ${NOMBRE_RED[valor.red]} ${valor.encendido ? 'ENCENDIDA' : 'APAGADA'} desde el CRM en ${hechos.length} bandeja(s).`);
    return this.estado(cuentaId);
  }

  private async auditarIa(contexto: Contexto, cuentaId: string, red: RedSocial, encender: boolean, hechos: unknown[], error: string | null): Promise<void> {
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: encender ? 'redes_ia_encendida' : 'redes_ia_apagada',
      recurso: 'redes_sociales',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { red, bandejas: hechos, ...(error ? { error: error.slice(0, 200) } : {}) },
    });
  }

  // ───────────────────────────── Reglas ─────────────────────────────

  /** `POST /api/redes-sociales/reglas`. Nace apagada si no dice otra cosa. */
  async crearRegla(contexto: Contexto, cuerpo: unknown): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const valor = this.validarRegla(cuerpo);
    await this.insertarRegla(contexto, cuentaId, valor);
    return this.estado(cuentaId);
  }

  private async insertarRegla(contexto: Contexto, cuentaId: string, valor: EntradaReglaPalabraClave): Promise<string> {
    const total = await this.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM redes_reglas WHERE cuenta_id = $1`, [cuentaId]);
    if (Number(total.rows[0]?.n ?? 0) >= 50) throw new ErrorConflicto('Ya hay 50 reglas: borra una antes de crear otra.');
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO redes_reglas (id, cuenta_id, nombre, redes, cuentas, palabras, publicaciones, exclusiones, respuestas_publicas, mensajes_privados,
                                 porcentaje, tope_diario, espera_minima, espera_maxima, una_por_persona, activa, orden, creado_por, actualizado_por)
       VALUES ($1, $2, $3, $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11, $12, $13, $14, $15, $16, $17, $18, $18)`,
      [id, cuentaId, ...this.columnas(valor), contexto.actor.id],
    );
    await this.auditarRegla(contexto, cuentaId, 'redes_regla_creada', id, null, valor);
    return id;
  }

  /** Los valores de una regla en el orden de las columnas de `INSERT`/`UPDATE`. */
  private columnas(v: EntradaReglaPalabraClave): unknown[] {
    return [
      v.nombre,
      v.redes,
      v.cuentas,
      v.palabras,
      v.publicaciones,
      v.exclusiones,
      v.respuestasPublicas,
      v.mensajesPrivados,
      v.porcentaje,
      v.topeDiario,
      v.esperaMinima,
      v.esperaMaxima,
      v.unaPorPersona,
      v.activa,
      v.orden,
    ];
  }

  /** `PUT /api/redes-sociales/reglas/:id`. */
  async editarRegla(contexto: Contexto, id: string, cuerpo: unknown): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const valor = this.validarRegla(cuerpo);
    const antes = await this.reglaDe(cuentaId, id);
    await this.db.query(
      `UPDATE redes_reglas SET nombre = $3, redes = $4::text[], cuentas = $5::text[], palabras = $6::text[], publicaciones = $7::text[],
              exclusiones = $8::text[], respuestas_publicas = $9::text[], mensajes_privados = $10::text[], porcentaje = $11, tope_diario = $12,
              espera_minima = $13, espera_maxima = $14, una_por_persona = $15, activa = $16, orden = $17,
              ultima_publica = NULL, ultima_privada = NULL, actualizado_por = $18, actualizado_en = now()
        WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, ...this.columnas(valor), contexto.actor.id],
    );
    await this.auditarRegla(contexto, cuentaId, 'redes_regla_editada', id, entradaDe(antes), valor);
    return this.estado(cuentaId);
  }

  /** `PUT /api/redes-sociales/reglas/:id/activa` `{ activa }`: encender o apagar sin tocar lo demás. */
  async activarRegla(contexto: Contexto, id: string, cuerpo: unknown): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const activa = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>)['activa'] : undefined;
    if (typeof activa !== 'boolean') throw new ErrorValidacion('Revisa el interruptor.', [{ campo: 'activa', mensaje: 'Debe ser sí o no.' }]);
    const antes = await this.reglaDe(cuentaId, id);
    await this.db.query(`UPDATE redes_reglas SET activa = $3, actualizado_por = $4, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, activa, contexto.actor.id]);
    await this.auditarRegla(contexto, cuentaId, activa ? 'redes_regla_encendida' : 'redes_regla_apagada', id, { activa: antes.activa }, { activa });
    return this.estado(cuentaId);
  }

  /** `POST /api/redes-sociales/reglas/:id/duplicar`: una copia APAGADA, con «(copia)» en el nombre, al final. */
  async duplicarRegla(contexto: Contexto, id: string): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const original = await this.reglaDe(cuentaId, id);
    const todas = await this.reglas(cuentaId);
    const sufijo = ' (copia)';
    const copia: EntradaReglaPalabraClave = {
      ...entradaDe(original),
      nombre: `${original.nombre.slice(0, 60 - sufijo.length)}${sufijo}`,
      activa: false,
      orden: Math.min(999, Math.max(0, ...todas.map((r) => r.orden)) + 1),
    };
    await this.insertarRegla(contexto, cuentaId, copia);
    return this.estado(cuentaId);
  }

  /** `DELETE /api/redes-sociales/reglas/:id`. El registro de lo que respondió se queda (con el nombre de la regla). */
  async borrarRegla(contexto: Contexto, id: string): Promise<EstadoRedesSociales> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.reglaDe(cuentaId, id);
    await this.db.query(`DELETE FROM redes_reglas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    await this.auditarRegla(contexto, cuentaId, 'redes_regla_borrada', id, entradaDe(antes), null);
    return this.estado(cuentaId);
  }

  private async reglaDe(cuentaId: string, id: string): Promise<ReglaInterna> {
    const r = (await this.reglas(cuentaId)).find((x) => x.id === id);
    if (!r) throw new ErrorNoEncontrado('Esa regla no existe.');
    return r;
  }

  private validarRegla(cuerpo: unknown): EntradaReglaPalabraClave {
    const { valor, detalles } = validarEntradaRegla(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa la regla.', detalles);
    return valor;
  }

  private async auditarRegla(contexto: Contexto, cuentaId: string, accion: string, id: string, antes: unknown, despues: unknown): Promise<void> {
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'redes_regla',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: (antes as Record<string, unknown> | null) ?? null,
      despues: (despues as Record<string, unknown> | null) ?? null,
    });
  }

  // ───────────────────────────── Simulador y publicaciones ─────────────────────────────

  /**
   * `POST /api/redes-sociales/simular`. Qué regla aplicaría a un comentario de ejemplo, si respondería (y con qué
   * probabilidad), qué versión saldría ahora y qué hace la IA. No envía nada ni guarda nada. «Una por persona» no se
   * puede saber sin la persona: se avisa.
   */
  async simular(contexto: Contexto, cuerpo: unknown): Promise<ResultadoSimulador> {
    const cuentaId = exigirCuenta(contexto);
    const { valor, detalles } = validarEntradaSimulador(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa el comentario de ejemplo.', detalles);
    const reglas = await this.reglas(cuentaId);
    const lugar = { ...(valor.cuenta ? { cuenta: valor.cuenta } : {}), publicacion: valor.publicacion };
    const ordenadas = reglas.map((r, i) => ({ r, i })).sort((a, b) => a.r.orden - b.r.orden || a.i - b.i).map(({ r }) => r);
    const resultados = ordenadas.map((r) => ({ id: r.id, nombre: r.nombre, resultado: resultadoDeRegla(valor.texto, valor.red, r, lugar).resultado }));
    const aplica = reglaQueAplica(valor.texto, valor.red, reglas, lugar);
    const ia = await this.iaParaSimulador(cuentaId, valor.red, valor.cuenta);
    const base = { reglas: resultados, ia };
    if (!aplica) {
      return { ...base, regla: null, palabra: null, responderia: 'no', probabilidad: 0, motivo: 'Ninguna regla encendida aplica a este comentario.', respondidasHoy: null, topeDiario: null, respuestaPublica: null, mensajePrivado: null, espera: null };
    }
    const { regla, palabra } = aplica;
    const indicePublica = siguienteVariante(regla.respuestasPublicas.length, regla.ultimaPublica);
    const indicePrivada = siguienteVariante(regla.mensajesPrivados.length, regla.ultimaPrivada);
    const conRegla = {
      ...base,
      regla: { id: regla.id, nombre: regla.nombre },
      palabra,
      respondidasHoy: regla.respondidasHoy,
      topeDiario: regla.topeDiario,
      respuestaPublica: indicePublica === null ? null : regla.respuestasPublicas[indicePublica]!,
      mensajePrivado: indicePrivada === null ? null : regla.mensajesPrivados[indicePrivada]!,
      espera: { minima: regla.esperaMinima, maxima: regla.esperaMaxima },
    };
    const activos = (await this.ajustes(cuentaId))[valor.red];
    const modo = modoComentarios(this.entorno);
    const no = (motivo: string): ResultadoSimulador => ({ ...conRegla, responderia: 'no', probabilidad: 0, motivo });
    if (!activos) return no(`Las respuestas a comentarios de ${NOMBRE_RED[valor.red]} están apagadas: enciéndelas arriba para que esta regla responda.`);
    if (modo === 'apagado') return no('Las respuestas a comentarios están en pausa general: por ahora no se responde ninguno.');
    if (regla.respondidasHoy >= regla.topeDiario) return no(`${TEXTO_MOTIVO_OMITIDO.tope} (${regla.topeDiario}).`);
    const prueba = modo === 'sombra' ? ' Por ahora es una prueba: se anota, pero no se publica.' : '';
    const persona = regla.unaPorPersona ? ' Si esa persona ya recibió una respuesta hoy, no se le vuelve a responder.' : '';
    if (regla.porcentaje >= 100) return { ...conRegla, responderia: 'si', probabilidad: 100, motivo: `Respondería siempre.${persona}${prueba}` };
    return {
      ...conRegla,
      responderia: 'a_veces',
      probabilidad: regla.porcentaje,
      motivo: `Respondería más o menos ${regla.porcentaje} de cada 100 comentarios como este.${persona}${prueba}`,
    };
  }

  /** Lo que hace la IA, para el simulador: nunca contesta comentarios; en los mensajes privados, según su interruptor. */
  private async iaParaSimulador(cuentaId: string, red: RedSocial, cuentaRed: string | null): Promise<ResultadoSimulador['ia']> {
    const medidas = (await this.bandejasMedidas()).filter((b) => b.red === red);
    let candidatas = medidas;
    if (cuentaRed && this.pagina?.bandejas) {
      const pagina = this.pagina.deCuentaRed?.(cuentaRed)?.paginaId ?? cuentaRed;
      const ids = new Set((await this.pagina.bandejas(cuentaId)).filter((b) => b.paginaId === pagina && b.bandejaId !== null).map((b) => b.bandejaId));
      if (ids.size) candidatas = medidas.filter((b) => ids.has(b.id));
    }
    const responde = candidatas.some((b) => b.iaEncendida === true);
    return {
      responde,
      texto: responde
        ? 'La IA no contesta comentarios, solo tus textos. Si la persona escribe por mensaje privado, la IA le responde.'
        : 'La IA no contesta comentarios, solo tus textos. Si la persona escribe por mensaje privado, la atiende el equipo en Chatwoot (la IA está apagada en esa cuenta).',
    };
  }

  /** `GET /api/redes-sociales/publicaciones?cuenta=<id>`: las publicaciones recientes de una cuenta conectada. */
  async publicaciones(contexto: Contexto, cuentaRed: string | undefined): Promise<PublicacionRed[]> {
    const cuentaId = exigirCuenta(contexto);
    const cuenta = (await this.cuentasParaReglas(cuentaId)).find((c) => c.id === cuentaRed);
    if (!cuenta) throw new ErrorNoEncontrado('Esa cuenta no está conectada.');
    if (!this.graph.publicaciones) return [];
    try {
      return await this.graph.publicaciones(cuenta.red, cuenta.id);
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`Meta no nos dio las publicaciones: ${(e as Error).message.slice(0, 160)}`);
    }
  }

  // ───────────────────────────── Comentarios (webhook de Meta) ─────────────────────────────

  /**
   * Lo que hace el receptor tras comprobar la firma: con `CRM_REDES_COMENTARIOS` apagado, nada (ni se guarda). Si no, lo
   * procesa en segundo plano (Meta quiere una respuesta rápida) y devuelve cuántos comentarios traía.
   */
  recibirAviso(cuerpo: unknown): { comentarios: number } {
    const modo = modoComentarios(this.entorno);
    if (modo === 'apagado') return { comentarios: 0 };
    const lista = comentariosDelAviso(cuerpo, this.meta());
    if (lista.length === 0) return { comentarios: 0 };
    this.enCurso = this.enCurso
      .then(() => this.procesarComentarios(lista))
      .catch((e: unknown) => this.log.warn(`No se pudo procesar un aviso de Meta: ${String((e as Error)?.message ?? e).slice(0, 200)}`));
    return { comentarios: lista.length };
  }

  /**
   * Meta deja UNA dirección de avisos por objeto (página, Instagram) y app. Si el negocio pegó su app en
   * «Conexiones», esa dirección es la del CRM, y el CRM le pasa a Chatwoot los avisos de MENSAJES (`messaging`/`standby`)
   * tal cual llegaron, con las mismas firmas: página → `/bot`, Instagram → `/webhooks/instagram` (las rutas de Chatwoot
   * 4.17.1). Los comentarios se quedan aquí. No espera a Chatwoot: si falla, lo dice el registro.
   */
  reenviarAChatwoot(cuerpoCrudo: Buffer | undefined, cabeceras: Record<string, string | undefined>): boolean {
    const cuenta = this.cuentaChatwoot();
    if (!cuerpoCrudo || !cuenta || !this.app?.actual()) return false;
    let raiz: Record<string, unknown>;
    try {
      raiz = JSON.parse(cuerpoCrudo.toString('utf8')) as Record<string, unknown>;
    } catch {
      return false;
    }
    const ruta = raiz['object'] === 'page' ? '/bot' : raiz['object'] === 'instagram' ? '/webhooks/instagram' : null;
    const entradas = Array.isArray(raiz['entry']) ? (raiz['entry'] as unknown[]) : [];
    const conMensajes = entradas.some((e) => !!e && typeof e === 'object' && (Array.isArray((e as Record<string, unknown>)['messaging']) || Array.isArray((e as Record<string, unknown>)['standby'])));
    if (!ruta || !conMensajes) return false;
    const encabezados: Record<string, string> = { 'Content-Type': 'application/json' };
    for (const k of ['x-hub-signature', 'x-hub-signature-256']) if (cabeceras[k]) encabezados[k] = cabeceras[k]!;
    void fetch(`${cuenta.baseUrl.replace(/\/+$/, '')}${ruta}`, { method: 'POST', headers: encabezados, body: cuerpoCrudo, redirect: 'error', signal: AbortSignal.timeout(8_000) }).then(
      (r) => {
        if (!r.ok) this.log.warn(`Chatwoot respondió ${r.status} a un aviso de mensajes de Meta (${ruta}).`);
      },
      (e: Error) => this.log.warn(`No se pudo pasar a Chatwoot un aviso de mensajes de Meta (${ruta}): ${e.message.slice(0, 160)}`),
    );
    return true;
  }

  /** Para las pruebas: espera a que termine lo que está en segundo plano. */
  esperar(): Promise<unknown> {
    return this.enCurso;
  }

  /**
   * Cada comentario, en orden. Una fila por comentario; el mismo comentario repetido no se responde dos veces. Al final,
   * se envían las respuestas programadas que ya tocan (las de espera 0 salen enseguida).
   */
  async procesarComentarios(lista: readonly ComentarioRecibido[]): Promise<AccionComentario[]> {
    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return [];
    const modo = modoComentarios(this.entorno);
    const ajustes = await this.ajustes(cuentaId);
    const hechas: AccionComentario[] = [];
    for (const c of lista) {
      const id = randomUUID();
      const autorHash = c.autorId ? this.sellador.hash(identidadDeRed(c.red, c.autorId)) : null;
      const nueva = await this.db.query(
        `INSERT INTO redes_comentarios (id, cuenta_id, red, comentario_id, autor_hash, accion, cuenta_red, recibido_en) VALUES ($1, $2, $3, $4, $5, 'pendiente', $6, $7)
         ON CONFLICT (cuenta_id, red, comentario_id) DO NOTHING`,
        [id, cuentaId, c.red, c.comentarioId, autorHash, c.cuentaRed, new Date(this.reloj())],
      );
      if ((nueva.rowCount ?? 0) === 0) continue;
      // Las reglas se leen en cada comentario: el tope del día y la versión que toca cambian con cada respuesta.
      const reglas = await this.reglas(cuentaId);
      hechas.push(await this.unComentario(cuentaId, id, c, modo, c.red === 'instagram' ? ajustes.instagram : ajustes.facebook, reglas, autorHash));
    }
    if (modo === 'encendido') await this.procesarProgramados();
    return hechas;
  }

  private async cerrar(
    cuentaId: string,
    filaId: string,
    accion: AccionComentario,
    extra: { regla?: Pick<ReglaPalabraClave, 'id' | 'nombre'>; palabra?: string | null; publica?: boolean; privada?: boolean; error?: string | null; lead?: string | null; motivo?: MotivoOmitido } = {},
  ): Promise<AccionComentario> {
    await this.db.query(
      `UPDATE redes_comentarios SET accion = $3, regla_id = $4, regla_nombre = $5, palabra = $6, publica = $7, privada = $8, error = $9, lead_id = $10,
              motivo = $11, autor_cifrado = NULL, programado_para = NULL
        WHERE id = $1 AND cuenta_id = $2`,
      [
        filaId,
        cuentaId,
        accion,
        extra.regla?.id ?? null,
        extra.regla?.nombre ?? null,
        extra.palabra?.slice(0, 40) ?? null,
        extra.publica ?? false,
        extra.privada ?? false,
        extra.error?.slice(0, 300) ?? null,
        extra.lead ?? null,
        extra.motivo ?? null,
      ],
    );
    return accion;
  }

  private async unComentario(
    cuentaId: string,
    filaId: string,
    c: ComentarioRecibido,
    modo: ReturnType<typeof modoComentarios>,
    activos: boolean,
    reglas: readonly ReglaInterna[],
    autorHash: string | null,
  ): Promise<AccionComentario> {
    if (c.propio) return this.cerrar(cuentaId, filaId, 'propio');
    if (!activos) return this.cerrar(cuentaId, filaId, 'apagado');
    const aplica = reglaQueAplica(c.texto, c.red, reglas, { cuenta: c.cuentaRed, publicacion: c.publicacionId });
    if (!aplica) return this.cerrar(cuentaId, filaId, 'sin_regla');
    const { regla, palabra } = aplica;
    const desde = inicioDelDiaBogota(this.reloj());
    const yaSeLeRespondioHoy =
      !!autorHash &&
      ((
        await this.db.query(`SELECT 1 FROM redes_comentarios WHERE cuenta_id = $1 AND autor_hash = $2 AND id <> $3 AND recibido_en >= $4 AND ${CUENTA_COMO_RESPONDIDO} LIMIT 1`, [
          cuentaId,
          autorHash,
          filaId,
          desde,
        ])
      ).rowCount ?? 0) > 0;
    const decision = decidirRespuesta(regla, { azar: this.azar(), respondidasHoy: regla.respondidasHoy, yaSeLeRespondioHoy });
    if (!decision.responder) return this.cerrar(cuentaId, filaId, 'omitido', { regla, palabra, motivo: decision.motivo! });
    if (modo !== 'encendido') return this.cerrar(cuentaId, filaId, 'sombra', { regla, palabra });
    if (faltaParaComentarios(c.red, this.meta(c.cuentaRed)).length) return this.cerrar(cuentaId, filaId, 'fallo', { regla, palabra, error: 'Falta la conexión con Meta.' });

    // La versión que toca de cada texto (en turno, sin repetir la última) y la hora: después de la última programada de
    // esta regla, con la espera al azar.
    const publica = siguienteVariante(regla.respuestasPublicas.length, regla.ultimaPublica);
    const privada = siguienteVariante(regla.mensajesPrivados.length, regla.ultimaPrivada);
    await this.db.query(`UPDATE redes_reglas SET ultima_publica = $3, ultima_privada = $4 WHERE id = $1 AND cuenta_id = $2`, [regla.id, cuentaId, publica, privada]);
    const ultima = await this.db.query<{ en: Date | string | null }>(
      `SELECT max(programado_para) AS en FROM redes_comentarios WHERE cuenta_id = $1 AND regla_id = $2 AND accion = 'programado'`,
      [cuentaId, regla.id],
    );
    const ahora = this.reloj();
    const base = Math.max(ahora, ultima.rows[0]?.en ? new Date(ultima.rows[0].en).getTime() : 0);
    const cuando = new Date(base + esperaAlAzar(regla.esperaMinima, regla.esperaMaxima, this.azar()) * 1_000);
    await this.db.query(
      `UPDATE redes_comentarios SET accion = 'programado', regla_id = $3, regla_nombre = $4, palabra = $5, variante_publica = $6, variante_privada = $7,
              programado_para = $8, autor_cifrado = $9
        WHERE id = $1 AND cuenta_id = $2`,
      [filaId, cuentaId, regla.id, regla.nombre, palabra?.slice(0, 40) ?? null, publica, privada, cuando, c.autorId ? this.cifrador.cifrar(c.autorId) : null],
    );
    return 'programado';
  }

  /**
   * envía las respuestas programadas que ya tocan (como mucho 10 por vuelta). Cada fila se toma una sola vez
   * (`FOR UPDATE SKIP LOCKED`), así que dos procesos del CRM no responden dos veces. Antes de enviar se vuelve a mirar
   * que la regla siga encendida, que los comentarios de esa red sigan encendidos y que el tope técnico siga en
   * «encendido»; si no, la fila queda «apagado». Devuelve cuántas se enviaron.
   */
  async procesarProgramados(): Promise<number> {
    const tomadas = await this.db.query<{
      id: string;
      cuenta_id: string;
      red: RedSocial;
      comentario_id: string;
      regla_id: string | null;
      palabra: string | null;
      variante_publica: number | null;
      variante_privada: number | null;
      autor_hash: string | null;
      autor_cifrado: string | null;
      cuenta_red: string | null;
    }>(
      `UPDATE redes_comentarios SET accion = 'pendiente'
        WHERE id IN (SELECT id FROM redes_comentarios WHERE accion = 'programado' AND programado_para <= $1
                      ORDER BY programado_para LIMIT ${PROGRAMADAS_POR_VUELTA} FOR UPDATE SKIP LOCKED)
          AND accion = 'programado'
        RETURNING id, cuenta_id, red, comentario_id, regla_id, palabra, variante_publica, variante_privada, autor_hash, autor_cifrado, cuenta_red`,
      [new Date(this.reloj())],
    );
    let enviadas = 0;
    for (const f of tomadas.rows) {
      const regla = f.regla_id ? (await this.reglas(f.cuenta_id)).find((r) => r.id === f.regla_id) : undefined;
      const ajustes = await this.ajustes(f.cuenta_id);
      if (!regla) {
        await this.cerrar(f.cuenta_id, f.id, 'fallo', { error: 'La regla se borró antes de responder.' });
        continue;
      }
      if (!regla.activa || !ajustes[f.red] || modoComentarios(this.entorno) !== 'encendido') {
        await this.cerrar(f.cuenta_id, f.id, 'apagado', { regla, palabra: f.palabra });
        continue;
      }
      const texto = (lista: string[], i: number | null) => (i === null || lista.length === 0 ? null : lista[i % lista.length]!);
      const publicaTexto = texto(regla.respuestasPublicas, f.variante_publica);
      const privadaTexto = texto(regla.mensajesPrivados, f.variante_privada);
      let publica = false;
      let privada = false;
      const errores: string[] = [];
      if (publicaTexto) {
        try {
          await this.graph.responderPublico(f.red, f.comentario_id, publicaTexto, f.cuenta_red);
          publica = true;
        } catch (e) {
          errores.push(`Respuesta pública: ${(e as Error).message}`);
        }
      }
      if (privadaTexto) {
        try {
          await this.graph.responderPrivado(f.red, f.comentario_id, privadaTexto, f.cuenta_red);
          privada = true;
        } catch (e) {
          errores.push(`Mensaje privado: ${(e as Error).message}`);
        }
      }
      let autorId: string | null = null;
      try {
        autorId = f.autor_cifrado && this.cifrador.descifrar ? this.cifrador.descifrar(f.autor_cifrado) : null;
      } catch {
        autorId = null;
      }
      // El lead: solo si se le respondió algo (un comentario sin respuesta no es un contacto).
      const lead = (publica || privada) && f.autor_hash && autorId ? await this.leadDelComentario(f.cuenta_id, f.red, autorId, f.autor_hash).catch(() => null) : null;
      await this.cerrar(f.cuenta_id, f.id, errores.length ? 'fallo' : 'respondido', { regla, palabra: f.palabra, publica, privada, error: errores.join(' · ') || null, lead });
      if (publica || privada) enviadas += 1;
    }
    return enviadas;
  }

  /**
   * El lead de quien comentó: el que ya tenga esa identidad (`<red>:<id>`, como `telefono_hash` o en `leads_identidades`)
   * o uno nuevo con origen de la red. Sin su nombre (no se guarda lo que trae Meta del comentario): «Comentó en
   * Instagram». Si después escribe por mensaje directo, el alta desde Chatwoot une su contacto a este lead.
   */
  private async leadDelComentario(cuentaId: string, red: RedSocial, autorId: string, autorHash: string): Promise<string | null> {
    const ya = await this.db.query<{ id: string }>(
      `SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2
       UNION ALL SELECT lead_id FROM leads_identidades WHERE cuenta_id = $1 AND identidad_hash = $2 LIMIT 1`,
      [cuentaId, autorHash],
    );
    if (ya.rows[0]) return ya.rows[0].id;
    const id = randomUUID();
    const insertado = await this.db.query<{ id: string }>(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
       VALUES ($1, $2, $3, $4, $5, $6, 'nuevo', $6)
       ON CONFLICT (cuenta_id, telefono_hash) DO NOTHING RETURNING id`,
      [id, cuentaId, this.cifrador.cifrar(`Comentó en ${NOMBRE_RED[red]}`), this.cifrador.cifrar(identidadDeRed(red, autorId)), autorHash, red],
    );
    const creado = insertado.rows[0]?.id;
    if (!creado) return null;
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'lead_creado',
      recurso: 'lead',
      recursoId: creado,
      solicitudId: randomUUID(),
      despues: { estado: 'nuevo', utmOrigen: red, origen: 'comentario' },
    });
    return creado;
  }
}

/** Lo editable de una regla (para la auditoría y para duplicarla). Pura. */
function entradaDe(r: ReglaPalabraClave): EntradaReglaPalabraClave {
  return {
    nombre: r.nombre,
    redes: [...r.redes],
    cuentas: [...r.cuentas],
    palabras: [...r.palabras],
    publicaciones: [...r.publicaciones],
    exclusiones: [...r.exclusiones],
    respuestasPublicas: [...r.respuestasPublicas],
    mensajesPrivados: [...r.mensajesPrivados],
    porcentaje: r.porcentaje,
    topeDiario: r.topeDiario,
    esperaMinima: r.esperaMinima,
    esperaMaxima: r.esperaMaxima,
    unaPorPersona: r.unaPorPersona,
    activa: r.activa,
    orden: r.orden,
  };
}
