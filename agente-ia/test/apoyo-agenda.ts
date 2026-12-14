/**
 * auxiliares de las pruebas de las correcciones de la revisión (no registra pruebas). El montaje de
 * producción de e-buf-escenario.ts (CasosTurno con PGlite, cerebro real; Chatwoot, CRM, voz y modelo dobles) y un doble
 * del modelo que responde algo razonable según el último mensaje, como las sondas de A-AND. Todo sintético.
 */
import { Logger } from '@nestjs/common';
import type { MensajeModelo } from '../src/llm/cliente';
import type { PuertoCrm } from '../src/turnos/puertos';
import { montar, type Montaje, type OpcionesMontaje, type PasoEscenario } from './e-buf-escenario';

Logger.overrideLogger(false);

/** Respuesta «razonable» del doble del modelo según el último mensaje (como `modeloRazonable` de A-AND). */
export function modeloRazonable(m: MensajeModelo[]): string {
  const ultimo = String([...m].reverse().find((x) => x.role === 'user')?.content ?? '').toLowerCase();
  if (/price|cost|how much/.test(ultimo)) return 'The price depends on your assessment with the specialist. Would you like me to help you book it?';
  if (/plan premium|premium/.test(ultimo)) return 'The premium plan covers everything included in your service. Would you like me to help you book your assessment?';
  if (/\b(hello|hi|appointment|book|thanks)\b/.test(ultimo)) return 'Of course, I am happy to help you. What would you like to improve?';
  if (/aplicaci|sesion|varias/.test(ultimo)) return 'Depende de tu caso: cuántas aplicaciones necesitas lo define el profesional en la asesoría. ¿Quieres que te ayude a agendarla?';
  return 'Con gusto te cuento. ¿Te ayudo a agendar tu asesoría?';
}

export interface PasoPrueba {
  texto: string;
  /** IA28: la bandeja (inbox) del mensaje; por defecto la del montaje ('3'). */
  inboxId?: string;
  /** Segundos desde el inicio de la conversación (por defecto, 60 entre pasos). */
  enS?: number;
  conversacion?: string;
  /** D-A1 (EVAL-REV): el paso es una nota de voz del cliente ya transcrita (lo único que abre la voz). */
  transcrito?: boolean;
  /** EVAL-REV A3 (cambio 1): el estado en Chatwoot al llegar (por defecto `pending`), un archivo y la IA apagada en el chat. */
  estadoChatwoot?: string;
  adjunto?: string[];
  iaApagada?: boolean;
}

export interface SalidaPaso {
  texto: string;
  enviado: string[];
  notas: string[];
  voz: number;
  etiquetas: string[][];
  /** las etiquetas quitadas (solo con `quitarEtiqueta: true` en las opciones del montaje). */
  quitadas: string[];
  equipo: unknown[];
  abrir: number;
  flags: string[];
  motivo: string | null;
  estado: string | null;
  modelo: boolean;
}

/** Monta el agente y corre los pasos en orden, uno a uno; devuelve lo que salió en cada uno. */
export async function correr(pasos: readonly PasoPrueba[], opciones: OpcionesMontaje & { conversacion?: string; antes?: (m: Montaje) => Promise<void> | void } = {}): Promise<{ salidas: SalidaPaso[]; m: Montaje }> {
  const m = await montar('produccion', { modelo: modeloRazonable, ...opciones });
  if (opciones.antes) await opciones.antes(m);
  const salidas: SalidaPaso[] = [];
  let id = 70_000;
  let enS = 0;
  for (const p of pasos) {
    enS = p.enS ?? enS + 60;
    const antes = m.llamadas.length;
    const antesModelo = m.peticiones.length;
    const paso: PasoEscenario = {
      conversacion: p.conversacion ?? opciones.conversacion ?? '9281',
      texto: p.texto,
      enS,
      ...(p.inboxId ? { inboxId: p.inboxId } : {}),
      ...(p.estadoChatwoot ? { estadoChatwoot: p.estadoChatwoot } : {}),
      ...(p.adjunto ? { adjunto: p.adjunto } : {}),
      ...(p.iaApagada ? { iaApagada: true } : {}),
    };
    const t = { ...m.trabajo(paso, String((id += 1))), ...(p.transcrito ? { transcrito: true } : {}) };
    if (t.texto) await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
    await m.casos.procesar(t);
    const fila = (
      await (m.db as unknown as { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }).query(`SELECT flags, motivo, estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [t.mensajeId])
    ).rows[0];
    const nuevas = m.llamadas.slice(antes).filter((l) => l.conversacion === t.conversacionId || l.conversacion === '');
    const de = (met: string) => nuevas.filter((l) => l.metodo === met);
    salidas.push({
      texto: p.texto,
      enviado: de('enviar').map((l) => String(l.args[0])),
      notas: de('nota').map((l) => String(l.args[0])),
      voz: de('enviarNotaDeVoz').length,
      etiquetas: de('sumarEtiquetas').map((l) => l.args[0] as string[]),
      quitadas: de('quitarEtiqueta').map((l) => String(l.args[0])),
      equipo: de('asignarEquipo').map((l) => l.args[0]),
      abrir: de('abrir').length,
      flags: ((fila?.['flags'] as string[] | null) ?? []).map(String),
      motivo: (fila?.['motivo'] as string | null) ?? null,
      estado: (fila?.['estado'] as string | null) ?? null,
      modelo: m.peticiones.length > antesModelo,
    });
  }
  return { salidas, m };
}

/** Lo que leyó el cliente en un paso (texto enviado), en una sola cadena. */
export function leido(s: SalidaPaso): string {
  return s.enviado.join('\n\n');
}

/** Lo que se le dijo: el texto o, si salió solo como nota de voz (C-06), el texto que quedó en la nota privada. */
export function dicho(s: SalidaPaso): string {
  const delAudio = s.notas.find((n) => n.startsWith('Agente de IA: esta respuesta salió solo como nota de voz. Su texto: '));
  return delAudio ? delAudio.slice('Agente de IA: esta respuesta salió solo como nota de voz. Su texto: '.length) : leido(s);
}

/** Extiende el CRM doble del montaje (p. ej. con la agenda de la IA). */
export type ExtraCrm = Partial<PuertoCrm>;

/*
 * ─── Doble del calendario de la IA (contratos/src/agenda-ia.ts,) ────────────────────────────────────────────
 * Implementa el contrato del agente: franjas (solo válidas y con cupo), validar (motivo en el orden del contrato y hasta
 * 3 alternativas), apartar (revalida el cupo, idempotente por clave; la misma clave con otra hora da 409) y liberar.
 * El reloj es el de la prueba. Instantes con el desfase de la ciudad del negocio.
 */
import { randomUUID } from 'node:crypto';
import {
  partesFaltantesAgendaIa,
  type EstadoReservaAgendaIa,
  type FranjaAgendaIa,
  type MotivoAgendaIa,
  type PeticionApartarAgendaIa,
  type RespuestaApartarAgendaIa,
  type RespuestaConfirmarAgendaIa,
  type RespuestaFranjasAgendaIa,
  type RespuestaValidarAgendaIa,
} from '../src/comun/contratos';
import { ErrorDependencia } from '../src/nucleo/errores';

export interface FranjaDoble {
  inicio: string;
  fin: string;
  capacidad: number;
  ocupacion: number;
  bloqueada?: boolean;
}

export interface DobleAgendaIa {
  crm: Partial<PuertoCrm>;
  franjas: FranjaDoble[];
  activa: boolean;
  /** Días enteros que no se atienden y por qué (festivo, dia_off, cierre). */
  diasCerrados: Map<string, MotivoAgendaIa>;
  llamadas: { ruta: string; cuerpo: unknown }[];
  apartadas: Map<string, RespuestaApartarAgendaIa>;
  /** Hace fallar la próxima llamada (la API no responde). */
  fallar: boolean;
  /** Se llama justo después de responder `validar` (para simular que otro cliente aparta entre validar y apartar). */
  alValidar: (() => void) | null;
  /** el estado actual de cada reserva (por id); al repetir `apartar` con la misma clave, el CRM lo devuelve. */
  estados: Map<string, EstadoReservaAgendaIa>;
  /** cambia el estado de una reserva como lo haría el CRM (caducidad, la asesora en el panel o el agente); liberar o rechazar suelta el cupo. */
  cambiarEstado: (reservaId: string, estado: EstadoReservaAgendaIa) => void;
  /**
   * cómo responde `confirmar` la próxima vez: `ok` (lo normal: como el CRM), `lanza` (no responde o fuera del
   * contrato), `404` (el CRM aún no tiene la ruta). Vuelve a `ok` después de usarse.
   */
  confirmarFalla: 'lanza' | '404' | null;
  /** la conversación de cada reserva apartada (para `otra_conversacion`). */
  conversacionDe: Map<string, string>;
  /** se llama justo antes de responder `confirmar` (p. ej. para que la reserva caduque en medio). */
  antesDeConfirmar: (() => void) | null;
}

/** Franjas de 60 min de 8:00 a 17:00 (lunes a viernes) y de 8:00 a 13:00 (sábado) desde `desde` por `dias`, en la ciudad del negocio. */
export function franjasDeLaSemana(desde: string, dias: number, capacidad = 4): FranjaDoble[] {
  const salida: FranjaDoble[] = [];
  for (let i = 0; i < dias; i++) {
    const d = new Date(`${desde}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    const fecha = d.toISOString().slice(0, 10);
    const dia = d.getUTCDay();
    if (dia === 0) continue;
    const hasta = dia === 6 ? 13 : 17;
    for (let h = 8; h <= hasta; h++) {
      const hh = String(h).padStart(2, '0');
      const hf = String(h + 1).padStart(2, '0');
      salida.push({ inicio: `${fecha}T${hh}:00:00-05:00`, fin: `${fecha}T${hf}:00:00-05:00`, capacidad, ocupacion: 0 });
    }
  }
  return salida;
}

export function dobleAgendaIa(o: { franjas: FranjaDoble[]; ahora: () => Date; activa?: boolean; margenMin?: number; diasCerrados?: Record<string, MotivoAgendaIa> }): DobleAgendaIa {
  const margen = o.margenMin ?? 120;
  const d: DobleAgendaIa = {
    crm: {},
    franjas: o.franjas,
    activa: o.activa ?? true,
    diasCerrados: new Map(Object.entries(o.diasCerrados ?? {})),
    llamadas: [],
    apartadas: new Map(),
    fallar: false,
    alValidar: null,
    estados: new Map(),
    cambiarEstado: () => undefined,
    confirmarFalla: null,
    conversacionDe: new Map(),
    antesDeConfirmar: null,
  };
  d.cambiarEstado = (reservaId, estado) => {
    const antes = d.estados.get(reservaId);
    d.estados.set(reservaId, estado);
    const r = [...d.apartadas.values()].find((x) => x.ok && x.reservaId === reservaId);
    const ocupa = (e: EstadoReservaAgendaIa | undefined) => e === 'apartada' || e === 'confirmada';
    if (r?.ok && ocupa(antes) && !ocupa(estado)) {
      const franja = d.franjas.find((f) => Date.parse(f.inicio) === Date.parse(r.inicio));
      if (franja) franja.ocupacion = Math.max(0, franja.ocupacion - 1);
    }
  };
  const libre = (f: FranjaDoble) => !f.bloqueada && f.ocupacion < f.capacidad && !d.diasCerrados.has(f.inicio.slice(0, 10)) && Date.parse(f.inicio) >= o.ahora().getTime() + margen * 60_000;
  const comoFranja = (f: FranjaDoble): FranjaAgendaIa => ({ inicio: f.inicio, fin: f.fin, cupoLibre: f.capacidad - f.ocupacion });
  const validas = () => d.franjas.filter(libre).sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  const alternativas = (inicio: string) => {
    const despues = validas().filter((f) => Date.parse(f.inicio) > Date.parse(inicio));
    return (despues.length ? despues : validas()).slice(0, 3).map(comoFranja);
  };
  const alternativasDe = alternativas;
  const motivoDe = (inicio: string): MotivoAgendaIa | null => {
    if (!d.activa) return 'agenda_apagada';
    const ms = Date.parse(inicio);
    if (ms < o.ahora().getTime()) return 'pasado';
    const fecha = new Date(ms - 5 * 3_600_000).toISOString().slice(0, 10);
    const cerrado = d.diasCerrados.get(fecha);
    if (cerrado) return cerrado;
    const franja = d.franjas.find((f) => Date.parse(f.inicio) === ms);
    if (!franja) {
      const delDia = d.franjas.filter((f) => f.inicio.slice(0, 10) === fecha);
      if (!delDia.length) return new Date(ms - 5 * 3_600_000).getUTCDay() === 0 ? 'dia_off' : 'fuera_de_horario';
      return 'fuera_de_horario';
    }
    if (franja.bloqueada) return 'bloqueado';
    if (franja.ocupacion >= franja.capacidad) return 'lleno';
    if (ms < o.ahora().getTime() + margen * 60_000) return 'menos_de_margen';
    return null;
  };
  const anotar = (ruta: string, cuerpo: unknown) => {
    d.llamadas.push({ ruta, cuerpo: JSON.parse(JSON.stringify(cuerpo ?? null)) });
    if (d.fallar) {
      d.fallar = false;
      throw new ErrorDependencia('crm', `sin respuesta de agenda-ia/${ruta} (doble)`);
    }
  };
  d.crm = {
    async agendaIaFranjas(consulta): Promise<RespuestaFranjasAgendaIa> {
      anotar('franjas', consulta);
      if (!d.activa) return { activa: false, zona: 'America/Bogota', motivo: 'agenda_apagada', franjas: [] };
      // con `desde`, como el CRM: ese día y los `dias` siguientes (sin `desde`, todas: como antes en las pruebas).
      const desde = consulta.desde;
      const hasta = desde ? new Date(Date.parse(`${desde}T12:00:00Z`) + (consulta.dias ?? 7) * 86_400_000).toISOString().slice(0, 10) : null;
      const enRango = (f: FranjaDoble) => !desde || (f.inicio.slice(0, 10) >= desde && f.inicio.slice(0, 10) < hasta!);
      return { activa: true, zona: 'America/Bogota', motivo: null, franjas: validas().filter(enRango).map(comoFranja) };
    },
    async agendaIaValidar(p): Promise<RespuestaValidarAgendaIa> {
      anotar('validar', p);
      const motivo = motivoDe(p.inicio);
      const r: RespuestaValidarAgendaIa =
        motivo === null
          ? { valida: true, motivo: null, alternativas: [], escalarAPersona: false }
          : { valida: false, motivo, alternativas: motivo === 'agenda_apagada' || motivo === 'menos_de_margen' ? [] : alternativas(p.inicio), escalarAPersona: motivo === 'menos_de_margen' };
      d.alValidar?.();
      return r;
    },
    async agendaIaApartar(p: PeticionApartarAgendaIa): Promise<RespuestaApartarAgendaIa> {
      anotar('apartar', p);
      const previa = d.apartadas.get(p.idempotencia);
      if (previa) {
        if (previa.ok && previa.inicio !== p.inicio) throw new ErrorDependencia('crm', '409 en agenda-ia/apartar (doble)', 409);
        // Como el CRM: al repetir la petición, el estado ACTUAL de la reserva (puede estar liberada).
        return previa.ok ? { ...previa, estado: d.estados.get(previa.reservaId) ?? previa.estado } : previa;
      }
      const motivo = motivoDe(p.inicio);
      let r: RespuestaApartarAgendaIa;
      if (motivo === null) {
        const franja = d.franjas.find((f) => Date.parse(f.inicio) === Date.parse(p.inicio))!;
        franja.ocupacion += 1;
        r = { ok: true, reservaId: randomUUID(), inicio: franja.inicio, fin: franja.fin, estado: 'apartada' };
        d.estados.set(r.reservaId, 'apartada');
        d.conversacionDe.set(r.reservaId, p.conversacionId);
      } else {
        r = { ok: false, motivo, alternativas: motivo === 'menos_de_margen' ? [] : alternativas(p.inicio), escalarAPersona: motivo === 'menos_de_margen', reservaId: motivo === 'menos_de_margen' ? randomUUID() : null };
      }
      d.apartadas.set(p.idempotencia, r);
      return r;
    },
    async agendaIaLiberar(p) {
      anotar('liberar', p);
      // Como el CRM: solo una apartada se libera (y suelta su cupo); las demás devuelven su estado.
      const estado = d.estados.get(p.reservaId);
      if (estado !== 'apartada') return { ok: estado === 'liberada', estado: estado ?? 'liberada' };
      d.cambiarEstado(p.reservaId, 'liberada');
      return { ok: true, estado: 'liberada' };
    },
    /** como el CRM (contratos/src/agenda-ia.ts): idempotente por reserva, sin valores del perfil. */
    async agendaIaConfirmar(p): Promise<RespuestaConfirmarAgendaIa> {
      anotar('confirmar', p);
      const falla = d.confirmarFalla;
      d.confirmarFalla = null;
      const antes = d.antesDeConfirmar;
      d.antesDeConfirmar = null;
      antes?.();
      if (falla === 'lanza') throw new ErrorDependencia('crm', 'sin respuesta de agenda-ia/confirmar (doble)');
      if (falla === '404') throw new ErrorDependencia('crm', '404 en agenda-ia/confirmar (doble)', 404);
      const r = [...d.apartadas.values()].find((x) => x.ok && x.reservaId === p.reservaId);
      if (!r || !r.ok) return { ok: false, motivo: 'no_encontrada', estado: null, alternativas: [], faltan: [] };
      if (d.conversacionDe.get(r.reservaId) !== p.conversacionId) return { ok: false, motivo: 'otra_conversacion', estado: null, alternativas: [], faltan: [] };
      if (!d.activa) return { ok: false, motivo: 'agenda_apagada', estado: d.estados.get(r.reservaId) ?? 'apartada', alternativas: [], faltan: [] };
      const estado = d.estados.get(r.reservaId) ?? 'apartada';
      if (estado === 'confirmada') return { ok: true, reservaId: r.reservaId, inicio: r.inicio, fin: r.fin, estado: 'confirmada' };
      if (estado !== 'apartada') {
        // La misma hora primero si sigue libre; después, las siguientes.
        const misma = d.franjas.find((f) => Date.parse(f.inicio) === Date.parse(r.inicio) && libre(f));
        const alternativas = [...(misma ? [comoFranja(misma)] : []), ...alternativasDe(r.inicio)].slice(0, 3);
        return { ok: false, motivo: 'no_apartada', estado, alternativas, faltan: [] };
      }
      if (Date.parse(r.inicio) < o.ahora().getTime()) return { ok: false, motivo: 'pasado', estado, alternativas: alternativasDe(r.inicio), faltan: [] };
      const faltan = partesFaltantesAgendaIa(p.perfil);
      if (faltan.length) return { ok: false, motivo: 'datos_incompletos', estado, alternativas: [], faltan };
      d.estados.set(r.reservaId, 'confirmada');
      return { ok: true, reservaId: r.reservaId, inicio: r.inicio, fin: r.fin, estado: 'confirmada' };
    },
  };
  return d;
}
