/**
 * Paso 0: el agente real del repositorio, montado como en `app.module.ts` (CasosTurno, AgenteLlm, el cerebro con
 * herramientas de `crearCerebroHerramientas`, el revisor, la protección contra el abuso, la ráfaga), con la
 * `Configuracion` de verdad leída de las banderas de la fase grabada. Lo de fuera son dobles: Chatwoot (con su estado:
 * `pending` hasta que el agente la abre), el CRM (contexto y la Agenda de la IA con los horarios que se vieron en la
 * grabación) y el modelo (el grabado o el real). PostgreSQL es PGlite con las migraciones reales; Redis, en memoria.
 *
 * Una conversación se repite con la cola simulada (como `test/e-buf-escenario.ts`, `correrConCola`): cada mensaje llega a
 * su hora grabada, el webhook lo apunta en la ráfaga y la cola lo procesa; `EsperarTurno` lo vuelve a poner más tarde. El
 * reloj es el simulado (`reloj.ts`). Nada sale a la red: la URL del modelo es un puerto descartado salvo en `--en-vivo`.
 */
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../../src/comun/contratos';
import { crearCerebroHerramientas } from '../../src/cerebro/proveedor';
import { CerebroAgente } from '../../src/conocimiento/cerebro-agente';
import { Conocimiento } from '../../src/conocimiento/conocimiento';
import { AgenteLlm } from '../../src/llm/agente-llm';
import type { PuertoModelo } from '../../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../../src/llm/historial';
import { relojAgenda } from '../../src/motor/agenda-tiempo';
import type { BaseDatos } from '../../src/nucleo/base-datos';
import { EsperarTurno, type Colas } from '../../src/nucleo/colas';
import { Configuracion } from '../../src/nucleo/configuracion';
import { GuardiaAbuso } from '../../src/abuso/guardia';
import { cargarMapaAreas } from '../../src/turnos/areas';
import { CasosTurno, type TrabajoTurno } from '../../src/turnos/casos-turno';
import type { MensajeHistorial } from '../../src/turnos/historial-chatwoot';
import { relojNatural } from '../../src/turnos/naturalidad';
import type { PuertoChatwoot, PuertoCrm } from '../../src/turnos/puertos';
import { MemoriaRafaga } from '../../src/turnos/rafaga';
import { basePGlite, redisEnMemoria, redisRafagaEnMemoria } from '../../test/apoyo';
import { conocimientoSembrado } from '../../test/apoyo-crm-sembrado';
import { dobleAgendaIa, franjasDeLaSemana, type FranjaDoble } from '../../test/apoyo-agenda';
import { instalarReloj } from './reloj';
import type { ConversacionOro, DatosCita, FotoTurno, Grabacion, PasoRepetido } from './tipos';

Logger.overrideLogger(false);

/** Lo que la `Configuracion` exige y no importa fuera de línea (sin secretos: valores de relleno). */
const RELLENO: Record<string, string> = {
  DATABASE_URL: 'postgres://sin-uso@127.0.0.1:9/sin-uso',
  REDIS_URL: 'redis://127.0.0.1:9',
  CHATWOOT_URL: 'http://127.0.0.1:9',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_BOT_TOKEN: 'sin-uso',
  CHATWOOT_BOT_SECRETO: 'sin-uso',
  CHATWOOT_TOKEN_LECTURA: 'sin-uso',
  AGENTE_TOKEN_SERVICIO: 'sin-uso-sin-uso-sin-uso-sin-uso-0000',
  CRM_URL: 'http://127.0.0.1:9',
};
/** Las banderas que cambian entre fases: se limpian antes de poner las de la fase. */
const BANDERAS_DE_FASE = ['AGENTE_CEREBRO', 'AGENTE_REVISOR', 'AGENTE_EXTRACCION', 'AGENTE_VALIDADOR', 'AGENTE_AGENDA_IA_CONFIRMA', 'AGENTE_CEREBRO_SEUDONIMIZA', 'AGENTE_REVISOR_LIGERO'];

/** Pone en `process.env` las banderas de la fase (el agente las lee al construirse y en cada turno). */
export function ponerEntorno(entorno: Record<string, string>, enVivo: boolean): void {
  for (const k of BANDERAS_DE_FASE) delete process.env[k];
  for (const [k, v] of Object.entries(RELLENO)) process.env[k] = v;
  if (!enVivo) {
    // Fuera de línea el modelo es el grabado: el cliente real nunca se construye, y si algo lo intentara, no hay a dónde ir.
    process.env['LLM_URL'] = 'http://127.0.0.1:9';
    process.env['LLM_CLAVE'] = 'sin-uso';
  }
  for (const [k, v] of Object.entries(entorno)) process.env[k] = v;
}

/** La base y el conocimiento, una vez por fase (cada conversación usa su propio id). */
export class Banco {
  private constructor(
    readonly db: BaseDatos,
    readonly cerebroAgente: CerebroAgente,
    readonly conocimiento: Conocimiento,
    private readonly cerrarBase: () => Promise<void>,
  ) {}

  static async abrir(): Promise<Banco> {
    const base = await basePGlite();
    const db = base.db as unknown as BaseDatos;
    const cerebroAgente = new CerebroAgente(db, { cerebro: 'encendido' } as Configuracion);
    await cerebroAgente.onApplicationBootstrap();
    const conocimiento = new Conocimiento(db);
    await conocimiento.onApplicationBootstrap();
    return new Banco(db, cerebroAgente, conocimiento, () => base.pg.close());
  }

  cerrar(): Promise<void> {
    return this.cerrarBase();
  }
}

/** Un mensaje del cliente con su hora (ms) y su lugar en el oro. */
export interface MensajeAgendado {
  n: number;
  turno: number;
  texto: string;
  adjunto: 'audio' | null;
  enMs: number;
  /** El id de Chatwoot del mensaje en la grabación, si lo hay. */
  id?: number;
}

/** Hora de inicio por defecto sin grabación: martes, 10:00 en la ciudad del negocio (día hábil, en horario). */
export const INICIO_SIN_GRABACION = Date.parse('2026-11-17T15:00:00Z');

/** Los mensajes del oro con su hora: la grabada si hay grabación con los mismos mensajes; si no, una por minuto. */
export function agendarMensajes(oro: ConversacionOro, grabacionDada: Grabacion | null): { mensajes: MensajeAgendado[]; inicioMs: number; avisos: string[] } {
  // La grabación por llamada (--en-vivo) se hizo con las horas sintéticas: se repite con las mismas.
  const grabacion = grabacionDada?.formato === 'oro-grabacion/1' ? grabacionDada : null;
  const avisos: string[] = [];
  const planos: { turno: number; texto: string; adjunto: 'audio' | null; separacion: number; pausa: number }[] = [];
  for (const t of oro.turnos) t.mensajes.forEach((texto, i) => planos.push({ turno: t.n, texto, adjunto: t.adjunto ?? null, separacion: t.separacionS ?? 1, pausa: i === 0 ? (t.pausaAntesS ?? 0) : 0 }));
  const inicioMs = grabacion ? Date.parse(grabacion.inicio) : INICIO_SIN_GRABACION;
  const grabados = grabacion?.mensajes ?? [];
  const mismos = grabados.length === planos.length && grabados.every((g, i) => normal(g.texto) === normal(planos[i]!.texto));
  if (grabacion && !mismos) avisos.push(`los mensajes de la grabación no son los del oro: se usan horas sintéticas`);
  let ms = inicioMs;
  const mensajes = planos.map((p, i) => {
    if (mismos) ms = inicioMs + grabados[i]!.enS * 1000;
    else if (i > 0) ms += p.turno !== planos[i - 1]!.turno ? 60_000 + p.pausa * 1000 : p.separacion * 1000;
    const id = mismos ? grabados[i]!.id : undefined;
    return { n: i + 1, turno: p.turno, texto: p.texto, adjunto: p.adjunto, enMs: ms, ...(id !== undefined ? { id } : {}) };
  });
  return { mensajes, inicioMs, avisos };
}

function normal(t: string): string {
  return t.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Los horarios de la agenda doble: los que se ofrecieron o apartaron en la grabación; sin grabación, dos semanas hábiles. */
export function franjasDeLaGrabacion(grabacionDada: Grabacion | null, inicioMs: number): FranjaDoble[] {
  // Como en `agendarMensajes`: la grabación por llamada se hizo con la agenda sintética.
  const grabacion = grabacionDada?.formato === 'oro-grabacion/1' ? grabacionDada : null;
  const inicios = new Set<string>();
  for (const t of grabacion?.turnos ?? []) for (const f of t.flags) {
    const m = /^agenda_ia:(?:ofrecida|inicio)=(.+)$/.exec(f);
    if (m) inicios.add(m[1]!);
  }
  for (const r of grabacion?.fin.reservas ?? []) inicios.add(r.inicio);
  if (!inicios.size) {
    const manana = new Date(inicioMs + 86_400_000 - 5 * 3_600_000).toISOString().slice(0, 10);
    return franjasDeLaSemana(manana, 14);
  }
  return [...inicios].sort().map((inicio) => ({ inicio, fin: new Date(Date.parse(inicio) + 3_600_000).toISOString(), capacidad: 4, ocupacion: 0 }));
}

function datosCita(d: { nombres: string | null; apellidos: string | null; tipoDocumento: string | null; numeroDocumento: string | null; edad: number | null } | null): DatosCita | null {
  if (!d) return null;
  const s: DatosCita = {};
  if (d.nombres) s.nombres = d.nombres;
  if (d.apellidos) s.apellidos = d.apellidos;
  if (d.tipoDocumento) s.tipoDocumento = d.tipoDocumento as DatosCita['tipoDocumento'];
  if (d.numeroDocumento) s.numeroDocumento = d.numeroDocumento;
  if (d.edad !== null && d.edad !== undefined) s.edad = d.edad;
  return Object.keys(s).length ? s : null;
}

export interface OpcionesRepeticion {
  oro: ConversacionOro;
  grabacion: Grabacion | null;
  entorno: Record<string, string>;
  modelo: PuertoModelo & { mensajeEnCurso: number };
  banco: Banco;
  /** Id de la conversación en la base (único por corrida). */
  conversacionId: string;
  enVivo?: boolean;
}

export interface Repeticion {
  pasos: PasoRepetido[];
  fotos: FotoTurno[];
  reservasFinales: { estado: string; inicio: string }[];
  avisos: string[];
}

/** Repite una conversación del oro contra el agente real. Nunca deja el reloj simulado instalado. */
export async function repetirConversacion(o: OpcionesRepeticion): Promise<Repeticion> {
  const { mensajes, inicioMs, avisos } = agendarMensajes(o.oro, o.grabacion);
  ponerEntorno(o.entorno, o.enVivo === true);
  const reloj = instalarReloj(inicioMs);
  const relojAgendaAntes = relojAgenda.ahora;
  const relojNaturalAntes = relojNatural.ahora;
  relojAgenda.ahora = () => new Date(reloj.ahora());
  relojNatural.ahora = () => new Date(reloj.ahora());
  try {
    return await correr(o, mensajes, avisos, reloj);
  } finally {
    relojAgenda.ahora = relojAgendaAntes;
    relojNatural.ahora = relojNaturalAntes;
    reloj.desinstalar();
  }
}

async function correr(o: OpcionesRepeticion, mensajes: MensajeAgendado[], avisos: string[], reloj: ReturnType<typeof instalarReloj>): Promise<Repeticion> {
  const conv = o.conversacionId;
  const db = o.banco.db;
  const q = db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
  await q.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES ($1, 'pendiente', false)`, [conv]);
  const configuracion = new Configuracion();
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });

  // ── Chatwoot doble, con estado y con los mensajes (la lectura del historial que hace el agente con el token). ──
  let estadoChatwoot = 'pending';
  // Ids de Chatwoot únicos en la base compartida (el turno se deduplica por id de mensaje).
  const primerId = mensajes.find((m) => m.id !== undefined)?.id;
  let idChatwoot = primerId !== undefined ? primerId - 1 : 100_000 + (Number(conv) % 100_000) * 1_000;
  const log: MensajeHistorial[] = [];
  // Lo que pasó en Chatwoot antes del primer mensaje del oro (ella y una persona del equipo, sin la IA), con ids anteriores.
  const previos = o.oro.previos ?? [];
  const inicioConversacion = mensajes[0]?.enMs ?? INICIO_SIN_GRABACION;
  previos.forEach((m, i) => {
    idChatwoot += 1;
    const equipo = m.autor === 'equipo';
    log.push({ id: idChatwoot, tipo: equipo ? 1 : 0, privado: false, texto: m.texto, creadoEnMs: inicioConversacion - m.minutosAntes * 60_000 + i, remitenteTipo: equipo ? 'user' : 'contact', remitenteId: equipo ? '9' : '77', estado: 'sent', adjuntos: [] });
  });
  let paso: PasoRepetido | null = null;
  const chatwoot: PuertoChatwoot = {
    async enviar(_c, texto) {
      paso?.respuestas.push(texto);
      log.push({ id: (idChatwoot += 1), tipo: 1, privado: false, texto, creadoEnMs: reloj.ahora(), remitenteTipo: 'agent_bot', remitenteId: '1', estado: 'sent', adjuntos: [] });
      return String(idChatwoot);
    },
    async nota(_c, texto) {
      paso?.notas.push(texto);
      log.push({ id: (idChatwoot += 1), tipo: 1, privado: true, texto, creadoEnMs: reloj.ahora(), remitenteTipo: 'agent_bot', remitenteId: '1', estado: 'sent', adjuntos: [] });
    },
    async abrir() {
      estadoChatwoot = 'open';
      if (paso) paso.abrio = true;
    },
    async asignarEquipo() {},
    async sumarEtiquetas() {},
    async quitarEtiqueta() {},
    async atributos() {},
    async conversacion() {
      return { estado: estadoChatwoot, asignada: null, recientes: [] };
    },
    async leerMensajes(_c, op) {
      return log.filter((m) => m.creadoEnMs >= op.desdeMs && (op.ultimoConocido === null || m.id > op.ultimoConocido)).slice(-op.tope);
    },
  };

  // ── CRM doble: el contexto y la Agenda de la IA (los horarios de la grabación). V05: se cae desde un mensaje. ──
  const doble = dobleAgendaIa({ franjas: franjasDeLaGrabacion(o.grabacion, mensajes[0]?.enMs ?? INICIO_SIN_GRABACION), ahora: () => new Date(reloj.ahora()) });
  let caido = false;
  // Formulario de Meta: su ficha del CRM, como en producción: el agente la lee en
  // cada turno y escribe campo por campo (registrar_datos y la captura). Sin `faltan` (el agente usa sus propias reglas para
  // apartar y pasar). Lo que trae el oro al empezar es del equipo (fuente `crm`) o de antes. El doble no protege nada: si el
  // agente pisa lo que corrigió el equipo, se ve en la ficha.
  const ficha: Record<string, { valor: string; fuente: string }> = Object.fromEntries(Object.entries(o.oro.ficha ?? {}).map(([k, v]) => [k, { ...v }]));
  const escritosFicha: string[] = [];
  const personaId = `00000000-0000-4000-8000-${conv.padStart(12, '0').slice(-12)}`;
  const leidaFicha = (persona: unknown) => ({ persona, campos: Object.fromEntries(Object.entries(ficha).map(([k, v]) => [k, { ...v }])), faltan: null, datosParaAgendarVersion: 1, rechazados: [] });
  const nombreFicha = [ficha['nombres']?.valor, ficha['apellidos']?.valor].filter(Boolean).join(' ') || null;
  const contexto = (): ContextoAgente => ({
    cuentaId: 'oro',
    persona: { tipo: 'lead', id: personaId, nombre: nombreFicha, nueva: true },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  });
  const siCae = <T>(f: () => T): T => {
    if (caido) throw new Error('CRM: sin respuesta (doble caído, V05)');
    return f();
  };
  const agenda = doble.crm;
  const fichaCrm = {
    fichaIa: async (persona: { tipo: string; id: string }) => siCae(() => (persona.id === personaId ? leidaFicha(persona) : { persona, campos: {}, faltan: null, rechazados: [] })),
    actualizarFichaIa: async (p: unknown) =>
      siCae(() => {
        const pedido = p as { persona: { tipo: string; id: string }; campos: { campo: string; valor: string; fuente: string }[] };
        if (pedido.persona.id !== personaId) return { persona: pedido.persona, campos: {}, faltan: null, rechazados: [] };
        for (const c of pedido.campos) {
          ficha[c.campo] = { valor: c.valor, fuente: c.fuente };
          escritosFicha.push(c.campo);
        }
        return leidaFicha(pedido.persona);
      }),
    // Como en producción, el CRM registra al acompañante de una menor: la menor que escribe se atiende por ese camino.
  };
  const crm: PuertoCrm = {
    ...(fichaCrm as Partial<PuertoCrm>),
    contexto: async () => siCae(contexto),
    pausa: async () => siCae(() => contexto().pausa),
    registrarConsentimiento: async () => siCae(() => undefined),
    marcarReferente: async () => undefined,
    registrarPrimeraRespuesta: async () => undefined,
    agendaIaFranjas: async (c) => siCae(() => agenda.agendaIaFranjas!(c)),
    agendaIaValidar: async (p) => siCae(() => agenda.agendaIaValidar!(p)),
    agendaIaApartar: async (p) => siCae(() => agenda.agendaIaApartar!(p)),
    agendaIaLiberar: async (p) => siCae(() => agenda.agendaIaLiberar!(p)),
    agendaIaConfirmar: async (p) => siCae(() => agenda.agendaIaConfirmar!(p)),
    // (corrida en vivo sobre producción): desde S3d y E9 el cerebro lee el catálogo, las reglas y los
    // temas del negocio del CRM; sin ellos «no puedo consultar el detalle de los servicios», nada se apartaba y fallaban
    // todos los criterios de agenda. El conocimiento sembrado de las pruebas (la base aprobada del repo), con el CRM caído
    // de V05 igual que lo demás.
    ...(Object.fromEntries(Object.entries(conocimientoSembrado()).map(([k, f]) => [k, (...a: unknown[]) => siCae(() => (f as (...x: unknown[]) => Promise<unknown>)(...a))])) as Partial<PuertoCrm>),
  };

  // ── El agente, como en app.module.ts. ──
  const memoria = historial as unknown as Historial;
  const agente = new AgenteLlm(db, configuracion, o.banco.conocimiento, memoria, o.modelo, o.banco.cerebroAgente);
  const cerebro = crearCerebroHerramientas(
    process.env,
    { modelo: o.modelo, crm: crm as Parameters<typeof crearCerebroHerramientas>[1]['crm'], historial, consumo: { db, tokensDia: configuracion.llm.tokensDia, turnosConversacion: configuracion.llm.turnosConversacion }, log: { warn: () => undefined } },
    { siempre: true },
  );
  const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
  const casos = new CasosTurno(db, {} as Colas, configuracion, chatwoot, crm, agente, rafaga as never, undefined, undefined, memoria, o.modelo, cerebro);
  casos.recomprobacionVitalMs = 0;
  casos.cargarAreas = () => cargarMapaAreas();
  casos.ahoraMs = () => reloj.ahora();
  casos.abuso = new GuardiaAbuso(undefined, undefined, { warn: () => undefined, log: () => undefined } as unknown as Logger);

  // ── La cola simulada. ──
  type Evento = { en: number; orden: number; correr: () => Promise<void> };
  const agendaEventos: Evento[] = [];
  let orden = 0;
  const poner = (en: number, f: () => Promise<void>) => agendaEventos.push({ en, orden: (orden += 1), correr: f });
  const pasos = new Map<number, PasoRepetido>();
  const pasoDe = (n: number): PasoRepetido => {
    let p = pasos.get(n);
    if (!p) pasos.set(n, (p = { mensaje: n, respuestas: [], notas: [], flags: [], estado: null, motivo: null, abrio: false }));
    return p;
  };
  const ids = new Map<string, number>();
  const procesar = async (t: TrabajoTurno, n: number, intento: number): Promise<void> => {
    paso = pasoDe(n);
    o.modelo.mensajeEnCurso = n;
    try {
      await casos.procesar(t);
    } catch (error) {
      if (error instanceof EsperarTurno) {
        poner(reloj.ahora() + error.ms, () => procesar(t, n, intento));
        return;
      }
      if (intento >= 5) {
        avisos.push(`mensaje ${n}: el turno falló 5 veces (${String((error as Error)?.message ?? error).slice(0, 120)})`);
        return;
      }
      poner(reloj.ahora() + 2_000 * 2 ** (intento - 1), () => procesar(t, n, intento + 1));
    } finally {
      paso = null;
    }
  };
  for (const m of mensajes) {
    poner(m.enMs, async () => {
      if (o.oro.crmCaidoDesdeMensaje !== undefined && m.n >= o.oro.crmCaidoDesdeMensaje) caido = true;
      // El id grabado (la misma semilla que en vivo) o el siguiente libre.
      idChatwoot = m.id !== undefined ? Math.max(idChatwoot + 1, m.id) : idChatwoot + 1;
      const mensajeId = String(idChatwoot);
      ids.set(mensajeId, m.n);
      log.push({ id: idChatwoot, tipo: 0, privado: false, texto: m.texto, creadoEnMs: m.enMs, remitenteTipo: 'contact', remitenteId: '77', estado: 'sent', adjuntos: m.adjunto ? [m.adjunto] : [] });
      const t: TrabajoTurno = {
        mensajeId,
        conversacionId: conv,
        texto: m.texto,
        estadoChatwoot,
        telefono: `+5730${conv.padStart(8, '0').slice(-8)}`,
        contactoId: `c${conv}`,
        nombre: o.grabacion?.contacto ?? o.oro.contacto ?? `Prueba ${o.oro.id}`,
        inboxId: '3',
        creadoEn: new Date(m.enMs).toISOString(),
        asignadoAlLlegar: null,
        ...(m.adjunto === 'audio' ? { adjunto: ['audio'], audio: { url: 'https://chatwoot.invalid/nota.ogg', tipo: 'audio/ogg', bytes: 18_445 } } : {}),
      };
      if (t.texto) await rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, m.enMs);
      await procesar(t, m.n, 1);
    });
  }

  const fotos: FotoTurno[] = [];
  const reservas = () =>
    [...doble.apartadas.values()]
      .filter((r): r is Extract<typeof r, { ok: true }> => r.ok === true && doble.conversacionDe.get(r.reservaId) === conv)
      .map((r) => ({ estado: doble.estados.get(r.reservaId) ?? r.estado, inicio: r.inicio }));
  const turnosDb = async () =>
    (await q.query(`SELECT chatwoot_mensaje_id::text AS m, estado, motivo, flags FROM turnos WHERE chatwoot_conversacion_id = $1`, [conv])).rows.map((f) => ({
      n: ids.get(String(f['m'])) ?? 0,
      estado: String(f['estado']),
      motivo: (f['motivo'] as string | null) ?? null,
      flags: ((f['flags'] as string[] | null) ?? []).map(String),
    }));
  let conPersonas = false;
  let datosPrevios: DatosCita | null = null;
  const fotografiar = async (turno: number) => {
    const delTurno = mensajes.filter((m) => m.turno === turno).map((m) => m.n);
    const filas = await turnosDb();
    for (const f of filas) {
      const p = pasoDe(f.n);
      p.flags = f.flags;
      p.estado = f.estado;
      p.motivo = f.motivo;
    }
    const pasosTurno = delTurno.map(pasoDe);
    const ofrecidas = (n: number) => filas.filter((f) => f.n === n).flatMap((f) => f.flags.map((x) => /^agenda_ia:ofrecida=(.+)$/.exec(x)?.[1]).filter((x): x is string => !!x));
    const antes = filas.filter((f) => f.n < (delTurno[0] ?? 0)).sort((a, b) => a.n - b.n).map((f) => ofrecidas(f.n)).filter((l) => l.length).at(-1) ?? [];
    const traspaso = pasosTurno.some((p) => p.abrio || p.estado === 'escalado');
    const datosDespues = datosCita(await historial.datosAgendaRecordados(conv));
    fotos.push({
      turno,
      respuestas: pasosTurno.flatMap((p) => p.respuestas),
      notas: pasosTurno.flatMap((p) => p.notas),
      flags: pasosTurno.flatMap((p) => p.flags),
      traspaso,
      yaConPersonas: conPersonas,
      datosAntes: datosPrevios,
      datosDespues,
      reservas: reservas(),
      ofrecidasAntes: antes,
      ofrecidasTurno: delTurno.flatMap(ofrecidas),
      mensajesCliente: mensajes.filter((m) => m.turno === turno).map((m) => m.texto),
      ficha: Object.fromEntries(Object.entries(ficha).map(([k, v]) => [k, { ...v }])),
      escritosFicha: [...new Set(escritosFicha)],
    });
    conPersonas = conPersonas || traspaso;
    datosPrevios = datosDespues;
  };

  let turnoAbierto: number | null = null;
  for (let vueltas = 0; agendaEventos.length; vueltas++) {
    if (vueltas > 5_000) throw new Error('la cola simulada no termina');
    agendaEventos.sort((a, b) => a.en - b.en || a.orden - b.orden);
    const siguiente = agendaEventos[0]!;
    // Antes de que llegue el primer mensaje del turno siguiente, la foto del turno que termina.
    const llega = mensajes.find((m) => m.enMs === siguiente.en && m.turno !== turnoAbierto && !fotos.some((f) => f.turno === m.turno));
    if (llega && turnoAbierto !== null && llega.turno !== turnoAbierto) await fotografiar(turnoAbierto);
    if (llega) turnoAbierto = llega.turno;
    agendaEventos.shift();
    reloj.fijar(Math.max(reloj.ahora(), siguiente.en));
    await siguiente.correr();
  }
  if (turnoAbierto !== null) await fotografiar(turnoAbierto);
  for (const t of o.oro.turnos) if (!fotos.some((f) => f.turno === t.n)) avisos.push(`turno ${t.n}: sin foto`);
  return { pasos: [...pasos.values()].sort((a, b) => a.mensaje - b.mensaje), fotos, reservasFinales: reservas(), avisos };
}
