import { ZONA_HORARIA } from '../zona';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { Controller, Get, Inject, NotFoundException, Optional, Param, Req, type Type } from '@nestjs/common';
import { MemoriaEstadoCerebro, type EstadoCerebro } from '../cerebro/estado';
import type { FuenteFichaCrm } from '../cerebro/ficha';
import { Historial } from '../llm/historial';
import { FLAG_APARTADA, ofrecidasDeFlags, PREFIJO_LIBERADA, reservaDeFlags } from '../motor/agenda-ia';
import type { DatosValidados } from '../motor/validar-datos';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion, type ConfiguracionRafaga } from '../nucleo/configuracion';
import { leerRafagaEnEspera, venceRafaga } from '../turnos/casos-turno';
import { PUERTO_CRM } from '../turnos/puertos';

/*
 * ─── R3-C: el estado del agente para el panel del sandbox LOCAL ──────────────────────────────────────
 *
 * `auditoria-r1/rendimiento.md` (R-04, R-10): el panel «Datos para agendar» leía la base y el Redis del agente con un
 * `docker exec` de 1,45 s por lectura. Aquí el agente lo da por HTTP, en milisegundos:
 *
 *   GET /sandbox/conversaciones/:id         → los 6 datos para agendar con su valor (C3), el nombre recordado, el estado de
 *                                              la agenda, el último turno (con lo del validador y del extractor) y la ráfaga
 *   GET /sandbox/conversaciones/:id/pulso   → solo la ráfaga y una «versión» que cambia cuando cambia algo (sondeo barato)
 *   GET /sandbox/salud                      → ¿el agente llega al CRM? y los tokens gastados hoy frente al tope
 *
 * SOLO LECTURA: ninguna ruta escribe en la base, en Redis, en Chatwoot ni en el CRM.
 *
 * SOLO EN EL SANDBOX LOCAL. Enseña los VALORES de los datos del cliente (C3), que en producción no salen de la memoria
 * volátil. Tres capas:
 *  1. el controlador solo se registra si `AGENTE_SANDBOX=1` (`controladoresSandbox()`, en `app.module.ts`); en producción
 *     la variable no existe y las rutas tampoco (404 de Nest);
 *  2. cada petición vuelve a mirar la variable (por si alguien lo registrara a mano);
 *  3. solo responde a esta máquina: loopback o el host de Docker (R3-I, H-L: antes, cualquier IP privada), y no viene por un
 *     proxy (`X-Forwarded-For`, lo que pondría Caddy). Igual que el resto del sandbox: `levantar.sh` publica el puerto del
 *     agente solo en 127.0.0.1.
 */

/** El interruptor: solo el valor exacto `1`. */
export function sandboxEncendido(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return (entorno['AGENTE_SANDBOX'] ?? '').trim() === '1';
}

/** Lo que `app.module.ts` registra: el controlador solo con `AGENTE_SANDBOX=1`; si no, nada (en producción no existe). */
export function controladoresSandbox(entorno: NodeJS.ProcessEnv = process.env): Type<unknown>[] {
  return sandboxEncendido(entorno) ? [ControladorSandbox] : [];
}

/** La dirección sin el prefijo IPv4 en IPv6 («::ffff:127.0.0.1» → «127.0.0.1»), en minúsculas. Pura. */
export function ipNormalizada(direccion: string | null | undefined): string {
  return (direccion ?? '').trim().replace(/^::ffff:/i, '').toLowerCase();
}

/** ¿Es esta misma máquina (127.0.0.0/8 o ::1)? Pura. */
export function esLoopback(direccion: string | null | undefined): boolean {
  const ip = ipNormalizada(direccion);
  return ip === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip);
}

/**
 * R3-I (H-L de -r4/verificador-r4b.md): antes valía cualquier IP privada (10/8, 172.16/12,
 * 192.168/16, fc00::/7…): cualquier contenedor de la red de Docker o cualquier equipo de la LAN leía cualquier
 * conversación. Ahora solo esta máquina (loopback) y las direcciones del HOST de Docker (`ipsHost`): el servidor del sandbox
 * (`ops/compose/local/sandbox/servidor.mjs`) corre en el anfitrión y llega por el puerto publicado en 127.0.0.1:4110, y
 * dentro del contenedor esa petición aparece con la IP de la puerta de enlace de la red de Docker. Pura.
 */
export function esClienteDelSandbox(direccion: string | null | undefined, ipsHost: readonly string[] = []): boolean {
  if (!direccion) return false;
  if (esLoopback(direccion)) return true;
  const ip = ipNormalizada(direccion);
  return ip.length > 0 && ipsHost.some((h) => ipNormalizada(h) === ip);
}

/**
 * La puerta de enlace por defecto de una tabla de rutas de Linux (`/proc/net/route`: la fila con destino 00000000; la
 * dirección va en hexadecimal y al revés, «0100A8C0» → «192.168.0.1»). `null` si no hay. Pura.
 */
export function puertaDeEnlace(rutas: string): string | null {
  for (const linea of rutas.split('\n').slice(1)) {
    const [, destino, puerta] = linea.trim().split(/\s+/);
    if (destino !== '00000000' || !puerta || !/^[0-9A-Fa-f]{8}$/.test(puerta) || puerta === '00000000') continue;
    const bytes = puerta.match(/../g)!.map((h) => parseInt(h, 16)).reverse();
    return bytes.join('.');
  }
  return null;
}

/** Variable opcional (solo local) con más direcciones del host, separadas por comas, si la red de Docker las cambia. */
export const VARIABLE_IPS_SANDBOX = 'AGENTE_SANDBOX_IPS';

/**
 * Las direcciones con que el host de Docker llega al agente: la puerta de enlace de la red del contenedor
 * (`/proc/net/route`), lo que resuelva `host.docker.internal` (Docker Desktop) y `AGENTE_SANDBOX_IPS`. Fuera de un
 * contenedor (las pruebas, Windows) suele quedar vacía y vale solo loopback. Nunca lanza.
 */
export async function ipsDelHostDocker(
  entorno: NodeJS.ProcessEnv,
  leer: (ruta: string) => Promise<string> = (ruta) => readFile(ruta, 'utf8'),
  resolver: (nombre: string) => Promise<string[]> = async (nombre) => (await lookup(nombre, { all: true })).map((d) => d.address),
): Promise<string[]> {
  const direccionesIp = new Set<string>();
  for (const ip of (entorno[VARIABLE_IPS_SANDBOX] ?? '').split(',')) if (ip.trim()) direccionesIp.add(ipNormalizada(ip));
  const puerta = await leer('/proc/net/route').then(puertaDeEnlace, () => null);
  if (puerta) direccionesIp.add(puerta);
  const resueltas = await Promise.race([resolver('host.docker.internal').catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), 1000).unref())]);
  for (const ip of resueltas) direccionesIp.add(ipNormalizada(ip));
  return [...direccionesIp];
}

// ── Lo que devuelve ──────────────────────────────────────────────────────────────────────────────────────────

export type EstadoDato = 'falta' | 'pedido' | 'dado' | 'rechazado';
export type ClaveDato = 'nombre' | 'tipo_documento' | 'numero_documento' | 'edad' | 'servicio' | 'dia_hora';
export interface FilaDato {
  clave: ClaveDato;
  titulo: string;
  estado: EstadoDato;
  /** El valor normalizado, legible («Laura Gómez», «Cédula de ciudadanía (CC)», «martes 17 de noviembre, 9:00 a. m.»). */
  valor: string | null;
  /** Una frase corta en español: por qué falta, por qué no pasó o qué significa. Sin códigos internos. */
  detalle: string | null;
}
export type EstadoAgendaSandbox = 'nada' | 'ofrecidas' | 'apartada' | 'confirmada' | 'paso_a_asesora';
export interface AgendaSandbox {
  estado: EstadoAgendaSandbox;
  /** Los horarios ofrecidos (ISO y legible), del turno más reciente que ofreció. */
  ofrecidas: { inicio: string; texto: string }[];
  /** El horario apartado o confirmado. */
  reserva: { inicio: string; texto: string } | null;
  /** Frase legible del estado. */
  texto: string;
}
export type FaseRafaga = 'libre' | 'esperando' | 'trabajando';
export interface RafagaSandbox {
  fase: FaseRafaga;
  /** Milisegundos que faltan para que el agente responda (solo en `esperando`). */
  restanteMs: number | null;
  /** Cuántos mensajes del cliente esperan una sola respuesta. */
  mensajes: number;
  /** La espera configurada (0 = sin espera: responde cada mensaje). */
  esperaS: number;
  topeS: number;
}
export interface TurnoSandbox {
  mensajeId: string;
  estado: string;
  motivo: string | null;
  flags: string[];
  escalar: boolean;
  redactadoPor: string | null;
  llamadasModelo: number | null;
  recibidoEn: string | null;
  terminadoEn: string | null;
}
export interface EstadoSandbox {
  conversacion: string;
  version: string;
  nombreRecordado: string | null;
  /** C3 tal cual (o `null`: nada recordado, o el extractor por modelo está apagado). */
  datosValidados: DatosValidados | null;
  /**
   * Sandbox (caso 3): con la cita para otra persona (el beneficiario), su relación con quien escribe («mamá»);
   * entonces `datosValidados` y `filas` son los de ELLA. `null`: la cita es para quien escribe.
   */
  paraQuien: string | null;
  filas: FilaDato[];
  avisos: string[];
  agenda: AgendaSandbox;
  ultimoTurno: (TurnoSandbox & { validador: string | null; extractor: string | null }) | null;
  rafaga: RafagaSandbox;
  modos: { extraccion: string; validador: string };
}

/** Una fila de `turnos` como la lee el controlador. */
export interface FilaTurnoSandbox {
  m: string | number;
  estado: string;
  motivo: string | null;
  flags: unknown;
  escalar: boolean | null;
  redactado_por?: string | null;
  llamadas_modelo?: number | null;
  recibido_en?: Date | string | null;
  terminado_en?: Date | string | null;
}

// ── Funciones puras (lo que se prueba) ───────────────────────────────────────────────────────────────────────

const flagsDe = (t: Pick<FilaTurnoSandbox, 'flags'>): string[] => (Array.isArray(t.flags) ? t.flags.filter((f): f is string => typeof f === 'string') : []);
const iso = (v: Date | string | null | undefined): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' && v ? v : null);

/** «martes 17 de noviembre, 9:00 a. m.» en la hora del negocio; si no es una fecha, el texto tal cual. Pura. */
export function fechaLegible(inicio: string): string {
  const ms = Date.parse(inicio);
  if (!Number.isFinite(ms)) return inicio;
  return new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ms));
}

const TIPOS_DOCUMENTO: Readonly<Record<string, string>> = {
  CC: 'Cédula de ciudadanía (CC)',
  TI: 'Tarjeta de identidad (TI)',
  CE: 'Cédula de extranjería (CE)',
  PA: 'Pasaporte (PA)',
  PPT: 'Permiso por protección temporal (PPT)',
  RC: 'Registro civil (RC)',
};

/** Por qué pasó la agenda a una asesora, en palabras. */
const MOTIVOS_ASESORA: Readonly<Record<string, string>> = {
  agenda_ia_sin_datos: 'No dio todos los datos; una asesora termina de agendar.',
  agenda_ia_confirmada: 'La cita quedó confirmada; una asesora la registra.',
};

/** Lo que el validador puede objetar (C4), en palabras. */
const MOTIVOS_VALIDADOR: Readonly<Record<string, string>> = {
  no_responde: 'no respondía lo que preguntó',
  repite: 'repetía algo ya dicho',
  pregunta_lo_sabido: 'preguntaba algo que ya sabía',
  incoherente: 'no era coherente con la conversación',
  promesa_falsa: 'prometía algo que no iba a pasar',
  contradice_agenda: 'contradecía el estado de la agenda',
  meta_texto: 'hablaba de sí misma en vez de responder',
  cortada: 'estaba cortada',
  varias_preguntas: 'hacía varias preguntas a la vez',
  inventa: 'inventaba información',
};
const motivosValidador = (lista: string) => lista.split('+').filter(Boolean).map((m) => MOTIVOS_VALIDADOR[m] ?? m.replace(/_/g, ' ')).join(', ');

/** Lo que hizo el revisor de respuestas en un turno, en una frase (o `null` si no actuó). Pura. */
export function resumenValidador(flags: readonly string[]): string | null {
  const con = (prefijo: string) => flags.find((f) => f.startsWith(prefijo))?.slice(prefijo.length);
  const rechazo = con('validador:rechazo:');
  if (flags.includes('validador:plantilla')) return `El revisor rechazó la respuesta dos veces${rechazo ? ` (${motivosValidador(rechazo)})` : ''} y salió un texto fijo.`;
  if (flags.includes('validador:regenerada')) return `El revisor rechazó la primera respuesta${rechazo ? ` porque ${motivosValidador(rechazo)}` : ''} y la IA la volvió a escribir.`;
  if (rechazo) return `El revisor rechazó la respuesta porque ${motivosValidador(rechazo)}.`;
  const sombra = con('validador:sombra:');
  if (sombra) return `El revisor (solo observa) la habría rechazado porque ${motivosValidador(sombra)}.`;
  if (flags.includes('validador:sin_respuesta')) return 'El revisor no contestó a tiempo; la respuesta salió sin revisar.';
  if (flags.includes('validador:ok')) return 'El revisor aprobó la respuesta.';
  return null;
}

/** El estado de la agenda leyendo los turnos en orden (del más viejo al más nuevo). Pura. */
export function agendaDeTurnos(turnos: readonly FilaTurnoSandbox[]): AgendaSandbox {
  let estado: EstadoAgendaSandbox = 'nada';
  let ofrecidas: string[] = [];
  let reserva: string | null = null;
  let motivoAsesora: string | null = null;
  for (const t of turnos) {
    const flags = flagsDe(t);
    const esDeAgenda = flags.some((f) => f.startsWith('agenda_ia')) || (t.motivo ?? '').startsWith('agenda_ia');
    if (flags.some((f) => f.startsWith(PREFIJO_LIBERADA))) {
      reserva = null;
      if (estado === 'apartada') estado = ofrecidas.length ? 'ofrecidas' : 'nada';
    }
    const nuevas = ofrecidasDeFlags(flags);
    if (nuevas.length) {
      ofrecidas = nuevas;
      if (!reserva) estado = 'ofrecidas';
    }
    const r = reservaDeFlags(flags);
    if (r) {
      reserva = r.inicio;
      estado = 'apartada';
    } else if (flags.includes(FLAG_APARTADA) && estado !== 'confirmada') estado = 'apartada';
    if (t.motivo === 'agenda_ia_confirmada' || flags.includes('agenda_ia_confirmada')) estado = 'confirmada';
    else if (t.motivo === 'agenda_ia_sin_datos' || flags.includes('agenda_ia_sin_datos') || (t.escalar === true && esDeAgenda && estado !== 'confirmada')) {
      estado = 'paso_a_asesora';
      motivoAsesora = MOTIVOS_ASESORA[t.motivo ?? ''] ?? 'La IA no pudo terminar de agendar; sigue una asesora.';
    } else if (estado === 'paso_a_asesora' && (nuevas.length || r)) {
      // Volvió a la IA y siguió agendando.
      estado = r ? 'apartada' : 'ofrecidas';
    }
  }
  const legibles = ofrecidas.map((inicio) => ({ inicio, texto: fechaLegible(inicio) }));
  const laReserva = reserva ? { inicio: reserva, texto: fechaLegible(reserva) } : null;
  const texto =
    estado === 'confirmada'
      ? `Cita confirmada${laReserva ? ` para el ${laReserva.texto}` : ''}.`
      : estado === 'apartada'
        ? `Horario apartado${laReserva ? ` (${laReserva.texto})` : ''}; falta confirmarlo.`
        : estado === 'ofrecidas'
          ? `La IA ofreció ${legibles.length === 1 ? 'un horario' : `${legibles.length} horarios`}; falta que elija.`
          : estado === 'paso_a_asesora'
            ? (motivoAsesora ?? 'La agenda pasó a una asesora.')
            : 'La IA aún no está agendando.';
  return { estado, ofrecidas: legibles, reserva: laReserva, texto };
}

/** Las partes del perfil que un flag `agenda:perfil=nombre+documento` dice que dio. */
const partesDadas = (flags: readonly string[]): string[] => flags.find((f) => f.startsWith('agenda:perfil='))?.slice('agenda:perfil='.length).split('+') ?? [];
/** Lo que pide un flag `agenda_pregunta:perfil_ia:nombre+documento`. */
const partesPedidas = (flags: readonly string[]): string[] =>
  flags.filter((f) => f.startsWith('agenda_pregunta:perfil_ia:')).flatMap((f) => f.slice('agenda_pregunta:perfil_ia:'.length).split('+'));
const valorDeFlag = (turnos: readonly FilaTurnoSandbox[], campo: string): string | null => {
  for (let i = turnos.length - 1; i >= 0; i -= 1) {
    const v = flagsDe(turnos[i]!).find((f) => f.startsWith(`agenda:${campo}=`))?.slice(`agenda:${campo}=`.length);
    if (v) return v;
  }
  return null;
};
const mayuscula = (t: string) => (t ? t.charAt(0).toLocaleUpperCase('es') + t.slice(1) : t);

/**
 * Las 6 filas fijas del panel «Datos para agendar», una por dato, con su valor y su estado. El valor sale de C3 (lo que el
 * extractor leyó y el código validó); con el extractor por reglas no hay valores guardados y la fila dice solo que lo dio.
 * Pura.
 */
export function filasDeDatos(entrada: {
  datos: DatosValidados | null;
  turnos: readonly FilaTurnoSandbox[];
  agenda: AgendaSandbox;
  nombreRecordado: string | null;
  /** R4c: el modo de extracción (`AGENTE_EXTRACCION`); sin él, `reglas` (como antes). */
  extraccion?: string;
}): FilaDato[] {
  const { datos, turnos, agenda, nombreRecordado } = entrada;
  const porModelo = entrada.extraccion === 'modelo';
  const todas = turnos.flatMap(flagsDe);
  const ultimas = turnos.length ? flagsDe(turnos[turnos.length - 1]!) : [];
  const dadas = new Set(turnos.flatMap((t) => partesDadas(flagsDe(t))));
  const pidiendo = new Set(partesPedidas(ultimas));
  const pedidasAntes = new Set(partesPedidas(todas));
  const rechazo = (...campos: string[]) => datos?.rechazados.find((r) => campos.includes(r.campo))?.motivo ?? null;
  const pedido = (parte: string): { estado: EstadoDato; detalle: string } =>
    pidiendo.has(parte)
      ? { estado: 'pedido', detalle: 'La IA lo está pidiendo ahora.' }
      : pedidasAntes.has(parte)
        ? { estado: 'pedido', detalle: 'La IA ya lo pidió y todavía falta.' }
        : { estado: 'falta', detalle: 'Todavía no se ha pedido.' };
  const noPaso = (motivo: string): { estado: EstadoDato; detalle: string } => ({ estado: 'rechazado', detalle: `No se aceptó: ${motivo}.` });
  // R4c (en vivo con AGENTE_EXTRACCION=modelo): tras confirmar la cita los valores se borran (privacidad) y el
  // panel decía «extracción por reglas». Ahora dice por qué no hay valor según el modo real.
  const porQueSinValor = !porModelo
    ? 'el valor no se guarda en este modo (extracción por reglas).'
    : agenda.estado === 'confirmada'
      ? 'los datos se borraron al confirmar la cita (por privacidad).'
      : 'el valor ya no está en la memoria (dura 24 horas y se borra al confirmar la cita o al pasar a una asesora).';
  const sinValor = porModelo ? `Lo dio; ${porQueSinValor}` : `Lo dio, pero ${porQueSinValor}`;

  // 1. Nombre y apellido.
  let nombre: Omit<FilaDato, 'clave' | 'titulo'>;
  if (datos?.nombres && datos.apellidos) nombre = { estado: 'dado', valor: `${datos.nombres} ${datos.apellidos}`, detalle: null };
  else if (!datos && dadas.has('nombre')) nombre = { estado: 'dado', valor: nombreRecordado, detalle: sinValor };
  else {
    const r = rechazo('nombres', 'apellidos');
    const parcial = datos?.nombres ?? nombreRecordado;
    const base = r ? noPaso(r) : pedido('nombre');
    nombre = { ...base, valor: parcial ?? null, detalle: parcial && !r ? `Solo dijo el nombre; falta el apellido. ${base.detalle}` : base.detalle };
  }

  // 2 y 3. Tipo y número de documento (se piden juntos).
  const docDadoSinValor = !datos && dadas.has('documento');
  const tipo: Omit<FilaDato, 'clave' | 'titulo'> = datos?.tipoDocumento
    ? { estado: 'dado', valor: TIPOS_DOCUMENTO[datos.tipoDocumento] ?? datos.tipoDocumento, detalle: null }
    : docDadoSinValor
      ? { estado: 'dado', valor: null, detalle: sinValor }
      : rechazo('tipoDocumento')
        ? { ...noPaso(rechazo('tipoDocumento')!), valor: null }
        : { ...pedido('documento'), valor: null };
  const numero: Omit<FilaDato, 'clave' | 'titulo'> = datos?.numeroDocumento
    ? { estado: 'dado', valor: datos.numeroDocumento, detalle: null }
    : docDadoSinValor
      ? { estado: 'dado', valor: null, detalle: sinValor }
      : rechazo('numeroDocumento')
        ? { ...noPaso(rechazo('numeroDocumento')!), valor: null }
        : { ...pedido('documento'), valor: null };

  // 4. Edad.
  let edad: Omit<FilaDato, 'clave' | 'titulo'>;
  if (datos?.edad != null) edad = { estado: 'dado', valor: `${datos.edad} años`, detalle: datos.fechaNacimiento ? `Nació el ${datos.fechaNacimiento}.` : null };
  else {
    const r = rechazo('edad', 'fechaNacimiento');
    edad = { ...(r ? noPaso(r) : pedido('edad')), valor: null };
  }

  // 5. Servicio.
  const servicioValor = datos?.servicio ?? valorDeFlag(turnos, 'servicio');
  const servicio: Omit<FilaDato, 'clave' | 'titulo'> = servicioValor
    ? { estado: 'dado', valor: mayuscula(servicioValor), detalle: null }
    : rechazo('servicio')
      ? { ...noPaso('lo que dijo no está entre los servicios del negocio'), valor: null }
      : { estado: 'falta', valor: null, detalle: 'Todavía no ha dicho para qué servicio.' };

  // 6. Día y hora: una sola fila para lo que pidió, lo ofrecido, lo apartado y lo confirmado.
  let diaHora: Omit<FilaDato, 'clave' | 'titulo'>;
  const preferencia = [valorDeFlag(turnos, 'dia'), valorDeFlag(turnos, 'hora')].filter(Boolean).join(', ');
  if (agenda.reserva && (agenda.estado === 'confirmada' || agenda.estado === 'apartada')) {
    diaHora = { estado: 'dado', valor: mayuscula(agenda.reserva.texto), detalle: agenda.estado === 'confirmada' ? 'Cita confirmada.' : 'Horario apartado; falta que confirme.' };
  } else if (agenda.estado === 'ofrecidas') {
    const r = rechazo('eleccion');
    diaHora = {
      estado: r ? 'rechazado' : 'pedido',
      valor: null,
      detalle: `${r ? 'Lo que eligió no es uno de los horarios ofrecidos. ' : ''}La IA ofreció: ${agenda.ofrecidas.map((o) => o.texto).join(' · ')}. Falta que elija uno.`,
    };
  } else if (agenda.reserva) diaHora = { estado: 'dado', valor: mayuscula(agenda.reserva.texto), detalle: agenda.texto };
  else diaHora = { estado: 'falta', valor: null, detalle: preferencia ? `Pidió: ${preferencia}. La IA aún no ofrece horarios.` : 'Todavía no hay un horario.' };

  return [
    { clave: 'nombre', titulo: 'Nombre y apellido', ...nombre },
    { clave: 'tipo_documento', titulo: 'Tipo de documento', ...tipo },
    { clave: 'numero_documento', titulo: 'Número de documento', ...numero },
    { clave: 'edad', titulo: 'Edad', ...edad },
    { clave: 'servicio', titulo: 'Servicio', ...servicio },
    { clave: 'dia_hora', titulo: 'Día y hora', ...diaHora },
  ];
}

/** Sandbox (caso 3): para quién es la cita, de la marca `agenda:para_quien=` del turno más reciente. Pura. */
export function paraQuienDeTurnos(turnos: readonly FilaTurnoSandbox[]): string | null {
  return valorDeFlag(turnos, 'para_quien');
}

/** Avisos legibles de la conversación (sin códigos). Pura. */
export function avisosDe(turnos: readonly FilaTurnoSandbox[], agenda: AgendaSandbox, datos: DatosValidados | null, paraQuien: string | null = null): string[] {
  const todas = turnos.flatMap(flagsDe);
  return [
    ...(agenda.estado === 'paso_a_asesora' ? [`${agenda.texto} Lo que escriba ahora ya no entra a la agenda de la IA; para otra prueba, empieza una conversación nueva.`] : []),
    ...(paraQuien
      ? [`Para quién es la cita: ${paraQuien}. Los datos de arriba son los de ella (su ficha en el CRM), no los de quien escribe.`]
      : datos?.datosDe === 'otra_persona' || todas.some((f) => f === 'agenda_ia:para_otra' || f === 'agenda_ia:otra_persona')
        ? ['La cita es para otra persona: la agenda una asesora.']
        : []),
    ...(todas.includes('agenda:perfil_no') ? ['No quiere dar sus datos por el chat.'] : []),
  ];
}

const EN_CURSO: ReadonlySet<string> = new Set(['decidido', 'redactando', 'enviando']);

/**
 * La ráfaga para la cuenta atrás: `esperando` (hay mensajes del cliente esperando una sola respuesta y aún no vence),
 * `trabajando` (el agente decide, redacta o envía) o `libre`. Pura: el reloj llega en `ahora`.
 */
export function rafagaDe(enEspera: unknown, estadosTurnos: readonly string[], configuracion: ConfiguracionRafaga | null | undefined, ahora: number): RafagaSandbox {
  const espera = configuracion ?? { esperaMs: 0, topeMs: 0 };
  const base = { esperaS: espera.esperaMs / 1000, topeS: espera.topeMs / 1000 };
  const r = leerRafagaEnEspera(enEspera);
  const trabajando = estadosTurnos.some((e) => EN_CURSO.has(e));
  if (r && !trabajando && espera.esperaMs > 0) {
    const restanteMs = venceRafaga(r, espera).vence - ahora;
    if (restanteMs > 0) return { fase: 'esperando', restanteMs, mensajes: r.mensajes.length, ...base };
    return { fase: 'trabajando', restanteMs: null, mensajes: r.mensajes.length, ...base };
  }
  if (trabajando || r || estadosTurnos.includes('esperando')) return { fase: 'trabajando', restanteMs: null, mensajes: r?.mensajes.length ?? 0, ...base };
  return { fase: 'libre', restanteMs: null, mensajes: 0, ...base };
}

// ── El controlador ───────────────────────────────────────────────────────────────────────────────────────────

interface PeticionSandbox {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | null };
  ip?: string;
}

/** Lo que el controlador necesita de la memoria volátil (lecturas). */
export type LecturaHistorial = Pick<Historial, 'datosAgendaRecordados' | 'nombreRecordado'> & Partial<Pick<Historial, 'datosBeneficiarioRecordados'>>;

@Controller('sandbox')
export class ControladorSandbox {
  /** El reloj (las pruebas lo sustituyen). */
  ahoraMs: () => number = () => Date.now();
  /** El entorno (las pruebas lo sustituyen). */
  entorno: NodeJS.ProcessEnv = process.env;
  /** R4c: el modo de extracción del entorno (`reglas` si no está). */
  private modoExtraccion(): string {
    return (this.entorno['AGENTE_EXTRACCION'] ?? '').trim().toLowerCase() || 'reglas';
  }

  constructor(
    // @Inject explícito: las pruebas corren con tsx, que no emite los metadatos de los tipos del constructor.
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Historial) private readonly historial: Historial,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Optional() @Inject(PUERTO_CRM) private readonly crm?: Pick<FuenteFichaCrm, 'fichaIa'> | null,
  ) {}

  /** El estado del cerebro (sin valores personales): de él, el beneficiario. `null` sin Redis. Nunca lanza. */
  private async estadoCerebro(id: string): Promise<Pick<EstadoCerebro, 'beneficiario' | 'citaPara'> | null> {
    const cliente = this.historial.clienteVolatil?.() ?? null;
    if (!cliente) return null;
    return new MemoriaEstadoCerebro(cliente).leer(id).catch(() => null);
  }

  /** R3-I (H-L): las direcciones del host de Docker (una vez por proceso). Las pruebas la sustituyen. */
  ipsDelHost: () => Promise<readonly string[]> = () => (this.ipsCache ??= ipsDelHostDocker(this.entorno));
  private ipsCache: Promise<readonly string[]> | null = null;

  /** Capas 2 y 3: el interruptor y esta máquina (loopback o el host de Docker). Lo demás, 404 (como si la ruta no existiera). */
  private async exigir(peticion: PeticionSandbox | undefined): Promise<void> {
    if (!sandboxEncendido(this.entorno)) throw new NotFoundException();
    if (peticion?.headers?.['x-forwarded-for']) throw new NotFoundException();
    const direccion = peticion?.socket?.remoteAddress ?? peticion?.ip;
    if (esLoopback(direccion)) return;
    if (!esClienteDelSandbox(direccion, await this.ipsDelHost())) throw new NotFoundException();
  }

  private id(crudo: string): string {
    if (!/^[1-9]\d{0,17}$/.test(crudo ?? '')) throw new NotFoundException();
    return crudo;
  }

  @Get('conversaciones/:id/pulso')
  async pulso(@Param('id') crudo: string, @Req() peticion?: PeticionSandbox): Promise<{ conversacion: string; version: string; rafaga: RafagaSandbox }> {
    await this.exigir(peticion);
    const id = this.id(crudo);
    const fila = (
      await this.db.query<{ rafaga_en_espera: unknown; n: string | number; ultimo: string | null; activos: string[] | null }>(
        `SELECT (SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = $1) AS rafaga_en_espera,
                count(*) AS n,
                md5(coalesce(string_agg(chatwoot_mensaje_id::text || ':' || estado || ':' || coalesce(terminado_en::text, ''), ',' ORDER BY chatwoot_mensaje_id), '')) AS ultimo,
                array_remove(array_agg(DISTINCT CASE WHEN estado IN ('esperando', 'decidido', 'redactando', 'enviando') THEN estado END), NULL) AS activos
           FROM turnos WHERE chatwoot_conversacion_id = $1`,
        [id],
      )
    ).rows[0];
    const rafaga = rafagaDe(fila?.rafaga_en_espera ?? null, fila?.activos ?? [], this.configuracion.rafaga, this.ahoraMs());
    return { conversacion: id, version: `${fila?.n ?? 0}|${fila?.ultimo ?? ''}|${rafaga.fase}|${rafaga.mensajes}`, rafaga };
  }

  @Get('conversaciones/:id')
  async conversacion(@Param('id') crudo: string, @Req() peticion?: PeticionSandbox): Promise<EstadoSandbox> {
    await this.exigir(peticion);
    const id = this.id(crudo);
    const [turnos, conversacion, datosDeQuienEscribe, nombreDeQuienEscribe, beneficiario, estadoCerebro] = await Promise.all([
      this.db
        .query<FilaTurnoSandbox>(
          `SELECT chatwoot_mensaje_id AS m, estado, motivo, flags, escalar, redactado_por, llamadas_modelo, recibido_en, terminado_en
             FROM turnos WHERE chatwoot_conversacion_id = $1 ORDER BY recibido_en, chatwoot_mensaje_id`,
          [id],
        )
        .then((r) => r.rows),
      this.db.query<{ rafaga_en_espera: unknown }>(`SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [id]).then((r) => r.rows[0] ?? null),
      this.historial.datosAgendaRecordados(id),
      this.historial.nombreRecordado(id),
      this.historial.datosBeneficiarioRecordados ? this.historial.datosBeneficiarioRecordados(id) : Promise.resolve(null),
      this.estadoCerebro(id),
    ]);
    // Sandbox (caso 3: el panel mostraba la ficha de quien escribe, «1 de 6»): con la cita para el beneficiario,
    // las filas son las de ELLA (sus datos recordados por el agente) y el panel dice para quién es.
    const paraQuienRecordado = beneficiario?.relacion ?? paraQuienDeTurnos(turnos);
    const paraQuien = paraQuienRecordado;
    const datos = paraQuien ? (beneficiario?.datos ?? null) : datosDeQuienEscribe;
    const nombreRecordado = paraQuien ? null : nombreDeQuienEscribe;
    const agenda = agendaDeTurnos(turnos);
    const rafaga = rafagaDe(conversacion?.rafaga_en_espera ?? null, turnos.map((t) => t.estado), this.configuracion.rafaga, this.ahoraMs());
    // El último turno que el agente decidió (los agrupados en una ráfaga y los que aún esperan no dicen nada).
    const decididos = turnos.filter((t) => t.estado !== 'esperando' && t.motivo !== 'rafaga_agrupada');
    const ultimo = decididos[decididos.length - 1] ?? null;
    const flagsUltimo = ultimo ? flagsDe(ultimo) : [];
    const fin = turnos[turnos.length - 1];
    return {
      conversacion: id,
      version: `${turnos.length}|${fin ? `${fin.m}:${fin.estado}:${iso(fin.terminado_en) ?? ''}` : ''}|${rafaga.fase}|${rafaga.mensajes}`,
      nombreRecordado,
      datosValidados: datos,
      paraQuien,
      filas: filasDeDatos({ datos, turnos, agenda, nombreRecordado, extraccion: this.modoExtraccion() }),
      avisos: avisosDe(turnos, agenda, datos, paraQuien),
      agenda,
      ultimoTurno: ultimo
        ? {
            mensajeId: String(ultimo.m),
            estado: ultimo.estado,
            motivo: ultimo.motivo,
            flags: flagsUltimo,
            escalar: ultimo.escalar === true,
            redactadoPor: ultimo.redactado_por ?? null,
            llamadasModelo: ultimo.llamadas_modelo ?? null,
            recibidoEn: iso(ultimo.recibido_en),
            terminadoEn: iso(ultimo.terminado_en),
            validador: resumenValidador(flagsUltimo),
            extractor: datos?.rechazados.length ? `No se aceptó: ${datos.rechazados.map((r) => `${r.campo} (${r.motivo})`).join('; ')}.` : null,
          }
        : null,
      rafaga,
      modos: {
        extraccion: this.modoExtraccion(),
        validador: (this.entorno['AGENTE_VALIDADOR'] ?? '').trim().toLowerCase() || 'apagado',
      },
    };
  }

  /**
   * Lo que la cabecera del sandbox comprobaba con dos `docker exec` (R-10): si el agente llega al CRM con su token (una
   * lectura de franjas, la misma de cada turno) y los tokens del modelo gastados hoy frente al tope. Solo lecturas.
   */
  @Get('salud')
  async salud(@Req() peticion?: PeticionSandbox): Promise<{ crm: { ok: boolean; estado: number | null; error: string | null }; consumo: { gastado: number | null; tope: number | null } }> {
    await this.exigir(peticion);
    const crm = await fetch(`${this.configuracion.crm.url.replace(/\/$/, '')}/agenda-ia/franjas?dias=1`, {
      headers: { Authorization: `Bearer ${this.configuracion.crm.token}` },
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => ({ ok: r.status === 200, estado: r.status, error: null }))
      .catch((e: unknown) => ({ ok: false, estado: null, error: String((e as { cause?: { code?: string } })?.cause?.code ?? (e as Error)?.message ?? e).slice(0, 80) }));
    const gastado = await this.db
      .query<{ g: string }>(`SELECT coalesce(sum(tokens_entrada + tokens_salida + tokens_reservados), 0)::bigint AS g FROM consumo_llm WHERE dia = (now() AT TIME ZONE '${ZONA_HORARIA}')::date`)
      .then((r) => Number(r.rows[0]?.g ?? 0))
      .catch(() => null);
    return { crm, consumo: { gastado, tope: Number.isFinite(this.configuracion.llm.tokensDia) ? this.configuracion.llm.tokensDia : null } };
  }
}
