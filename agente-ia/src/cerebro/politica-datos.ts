/*
 * ─── los «Datos para agendar», un HECHO que verifica el código ──────────────────────────────────
 *
 * y módulo IA: sin estos
 * datos el agente NO aparta un cupo y NO pasa a una persona:
 *  · nombre y apellido (basta uno de cada);
 *  · tipo y número de documento;
 *  · edad, un número (si dijo «soy mayor» sin número, se le pide el número: eso lo entiende el modelo). La validación del dato
 *    (su rango) la define el negocio en «Datos para agendar» del CRM, que la valida al apartar;
 *  · el servicio de interés, del catálogo (lo deduce el modelo de TODA la conversación, con sus herramientas);
 *  · el día y la hora, que en `apartar_horario` son el propio cupo elegido.
 * Única excepción: riesgo vital o urgencia (crisis, una reacción grave tras un servicio…): ahí no se piden datos.
 *
 * El lenguaje lo entiende el modelo (qué dijo, para quién, qué servicio); el código solo comprueba que los campos
 * estén registrados y validados (`registrar_datos` ya los ancla a lo que ella escribió y aplica las reglas duras). La lista
 * es «Datos para agendar» del CRM: aquí se comprueban sus fijos (`CAMPOS_EXIGIDOS`) y el CRM añade, en el `faltan` de la
 * ficha, los que sumó el negocio y lo que no cumple su validación (`faltanConElCrm`). Pura.
 */
import { CAMPOS_EXIGIDOS_IA, IA_POR_DEFECTO, type CampoExigidoIa, type PedirDatoIa } from '../comun/contratos';
import { textosDelAgente } from '../nucleo/textos-agente';
import type { DatosValidados } from '../motor/validar-datos';
import type { EstadoCerebro } from './estado';
import type { TonoVigente } from './instrucciones';

/**
 * Los campos fijos de «Datos para agendar» (`contratos/src/datos-agendar.ts`, los mismos que el CRM no deja quitar): los
 * obligatorios, la edad y el servicio.
 */
export type CampoExigido = CampoExigidoIa;
export const CAMPOS_EXIGIDOS: readonly CampoExigido[] = CAMPOS_EXIGIDOS_IA;

/**
 * Cómo se le explica al modelo cada campo que falta (sin valores) y cómo se le pide a ella en cada trato: «Mensajes fijos ›
 * Cómo pide cada dato» del CRM (los de siempre, en `IA_POR_DEFECTO.mensajesFijos.pedirDatos`).
 */
function comoPedir(campo: CampoExigido): PedirDatoIa {
  return textosDelAgente().mensajes.pedirDatos[campo];
}

export interface FaltanteDato {
  campo: CampoExigido;
  motivo: 'falta' | 'no_cumple';
}

/** Para comparar nombres de servicios: minúsculas, sin tildes ni espacios de más (como el CRM). Pura. */
export function nombreDeServicioComparable(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** ¿Son el mismo servicio (el mismo nombre, sin tildes ni mayúsculas)? Pura. */
export function mismoServicio(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b) && nombreDeServicioComparable(a!) === nombreDeServicioComparable(b!);
}

/**
 * «Asesoría» sola no es un servicio (la asesoría es la cita que se aparta; el
 * servicio de interés es para qué es). Lo mismo que comprueba el CRM al apartar (`esAsesoriaSola`). No es una lista
 * de palabras de lo que ella escribe: es el nombre que el modelo propone como servicio. Pura.
 */
export function esAsesoriaSola(nombre: string | null | undefined): boolean {
  return nombreDeServicioComparable(nombre ?? '').replace(/[^a-z]/g, '') === 'asesoria';
}

/**
 * El servicio de interés VERIFICADO contra el catálogo (`servicioCatalogo`, lo fija el código al comprobarlo), si
 * es el mismo del que se habla ahora (`servicio`); si no, `null`. Pura.
 */
export function servicioVerificado(estado: Pick<EstadoCerebro, 'servicio' | 'servicioCatalogo'>): string | null {
  const v = estado.servicioCatalogo ?? null;
  return v && mismoServicio(v, estado.servicio) && !esAsesoriaSola(v) ? v : null;
}

/**
 * Evidencia v2 (caso 3): el servicio verificado, si ELLA lo eligió o lo confirmó (`servicioElegido`,
 * que fija el código cuando el modelo lo declara con `eligioElla`); si no, `null`. Pura.
 */
export function servicioElegido(estado: Pick<EstadoCerebro, 'servicio' | 'servicioCatalogo' | 'servicioElegido'>): string | null {
  const v = servicioVerificado(estado);
  return v && mismoServicio(v, estado.servicioElegido) ? v : null;
}

/**
 * Lo que se le dice al modelo cuando el servicio es del catálogo pero ella no lo eligió ni lo confirmó: qué hace, de la
 * negocio («Comportamiento › Si encajan varios servicios»); cómo vuelve a llamar la herramienta y que nada quedó
 * apartado, del código (estructura de la herramienta y verificación de hechos).
 */
const NOTA_ELIGE_ELLA_HERRAMIENTA =
  'Cuando lo elija o lo confirme, vuelve a llamar la herramienta con servicio = el nombre EXACTO del catálogo y eligioElla: true. Nada quedó apartado ni pasado todavía: no digas que sí.';
export function notaEligeElla(): string {
  return `${textosDelAgente().eligeServicio} ${NOTA_ELIGE_ELLA_HERRAMIENTA}`;
}
/** La de siempre (sin CRM). */
export const NOTA_ELIGE_ELLA = `${IA_POR_DEFECTO.comportamiento.eligeServicio} ${NOTA_ELIGE_ELLA_HERRAMIENTA}`;

/**
 * Lo que falta para apartar un cupo o pasar a una persona, con lo que ya está registrado.  Con `catalogo` (antes
 * de apartar o de pasar a una persona PARA AGENDAR), el servicio tiene que estar verificado contra el catálogo: si hay
 * uno que no lo está («Asesoría», «obesidad», un nombre que no es del catálogo), `no_cumple`. Pura.
 */
export function faltanDatosParaAgendar(datos: DatosValidados | null, estado: Pick<EstadoCerebro, 'servicio' | 'noSeRealiza' | 'servicioCatalogo'>, opciones: { catalogo?: boolean } = {}): FaltanteDato[] {
  const hay = (v: string | null | undefined) => Boolean(v && v.trim());
  // se recorre la lista única (`CAMPOS_EXIGIDOS`); aquí solo cómo se comprueba cada campo.
  const motivo = (campo: CampoExigido): FaltanteDato['motivo'] | null => {
    switch (campo) {
      case 'edad':
        if (datos?.edad === null || datos?.edad === undefined) return 'falta';
        return null;
      case 'servicio':
        if (!hay(estado.servicio)) return 'falta';
        return opciones.catalogo && !servicioVerificado(estado) ? 'no_cumple' : null;
      default:
        return hay(datos?.[campo]) ? null : 'falta';
    }
  };
  return CAMPOS_EXIGIDOS.flatMap((campo) => {
    const m = motivo(campo);
    return m ? [{ campo, motivo: m }] : [];
  });
}

/**
 * Lo que se le dice al modelo cuando falta el servicio de interés del catálogo.
 * El modelo asesora: busca en el catálogo lo que corresponde a lo que ella quiere mejorar, le presenta lo que exista y le
 * pregunta cuál le interesa; si no hay nada en el catálogo para eso, se lo dice con honestidad y no agenda.
 */
export const NOTA_SERVICIO_DEL_CATALOGO =
  'Antes de apartar el cupo o de pasarla para agendar hace falta el servicio de interés, uno del catálogo del negocio, deducido de toda la conversación y sin inventar («Asesoría» sola no lo es: la asesoría es la cita). Si no está claro, asesórala: busca en el catálogo (buscar_servicio) lo que corresponde a lo que ella quiere mejorar, preséntale las opciones que existan y pregúntale cuál le interesa. Cuando lo elija, vuelve a llamar la herramienta con servicio = el nombre EXACTO del catálogo y eligioElla: true. Si en el catálogo no hay nada para eso, díselo con honestidad y no agendes. Nada quedó apartado ni pasado todavía: no digas que sí.';

/**
 * pasar a una persona SIN los datos para agendar se permite
 * en dos casos: (1) con riesgo vital o urgencia (o un síntoma suyo: salud), siempre y sin pedirlos; (2) cuando ya se
 * le pidieron una vez (en un turno anterior) y ella insiste. Un hecho del estado, no del lenguaje: que insiste lo decide el
 * modelo al volver a llamar pasar_a_asesora.
 * (suite en producción, PER-01 a PER-09: «transferencia sin
 * obstaculización ante solicitud de humano»): (3) pedir una persona (motivo `pide_humano`) pasa ya, sin exigir los datos.
 * Pura.
 */
export function traspasoSinDatosPermitido(estado: { traspasoPedidoEnTurno?: number | null; turnos: number; crisisEnTurno?: number | null; sintomaEnTurno?: number | null; ultimoTema?: string | null }, opciones: { motivoTemaSensible: boolean; riesgo?: boolean; pidePersona?: boolean }): 'riesgo' | 'insiste' | 'persona' | null {
  if (opciones.motivoTemaSensible || opciones.riesgo || (estado.crisisEnTurno !== null && estado.crisisEnTurno !== undefined) || (estado.sintomaEnTurno !== null && estado.sintomaEnTurno !== undefined)) return 'riesgo';
  if (estado.traspasoPedidoEnTurno !== null && estado.traspasoPedidoEnTurno !== undefined && estado.traspasoPedidoEnTurno < estado.turnos) return 'insiste';
  // Sandbox: el modelo clasificó el mensaje anterior como «pide una persona» (y le pidió los datos sin llamar a
  // pasar_a_asesora): si vuelve a pedirla, es la segunda vez.
  if (estado.ultimoTema === 'persona') return 'insiste';
  if (opciones.pidePersona) return 'persona';
  return null;
}

/** La explicación para el modelo de lo que falta (sin valores; con el mensaje del CRM si lo hay). Pura. */
export function explicarFaltantes(faltan: readonly (FaltanteDato | FaltanteDelCrm)[]): string {
  const partes = faltan.map((f) =>
    'mensaje' in f && f.mensaje
      ? `${f.campo} (${f.mensaje})`
      : f.motivo === 'no_cumple' && f.campo === 'edad'
        ? 'una edad válida (el CRM da su mensaje si no cumple)'
        : f.motivo === 'no_cumple' && f.campo === 'servicio'
          ? 'el servicio que le interesa, uno del catálogo (el que hay ahora no es un servicio del catálogo; «Asesoría» sola no lo es)'
          : (CAMPOS_EXIGIDOS.includes(f.campo as CampoExigido) ? comoPedir(f.campo as CampoExigido).modelo : f.campo),
  );
  return partes.join(', ');
}

/**
 * Qué frase de «Cómo pide cada dato» va con cada trato (el trato lo fija solo el tono publicado en el CRM): tú (cálido),
 * usted (formal) o neutro (personalizado).
 */
const FRASE_DEL_TRATO: Readonly<Record<TonoVigente, Exclude<keyof PedirDatoIa, 'modelo'>>> = { calido: 'tu', formal: 'usted', personalizado: 'neutro' };

/** ¿Lo que no cumple se explica con la frase del CRM (su `mensaje`), aparte de la lista de lo que falta? */
const conMensajeAparte = (f: FaltanteDato | FaltanteDelCrm): boolean => f.motivo === 'no_cumple' && f.campo !== 'servicio' && f.campo !== 'servicioInteres' && (f.campo === 'edad' || Boolean('mensaje' in f && f.mensaje));

/**
 * (sandbox, casos 5 y 10: «necesito su nombre, su apellido… (el que hay ahora no es un servicio del
 * catálogo; «Asesoría» sola no lo es)»): lo que falta, dicho a ella, corto y en el trato vigente («tu nombre, tu edad y
 * qué servicio te interesa valorar»; «su nombre…» de usted; «el nombre…» neutro). Lo que NO CUMPLE con un motivo (la
 * edad, el documento) no es un dato que falte: lo dice `noCumpleParaElla`. Pura.
 */
export function faltantesParaElla(faltan: readonly (FaltanteDato | FaltanteDelCrm)[], tono: TonoVigente): string {
  const frase = FRASE_DEL_TRATO[tono];
  const paraElla = (campo: CampoExigido) => comoPedir(campo)[frase];
  const partes = [
    ...new Set(
      faltan
        .filter((f) => !conMensajeAparte(f))
        .map((f) =>
          f.campo === 'servicioInteres'
            ? paraElla('servicio')
            : CAMPOS_EXIGIDOS.includes(f.campo as CampoExigido)
              ? paraElla(f.campo as CampoExigido)
              : null,
        ),
    ),
  ].filter((p): p is string => Boolean(p));
  if (partes.length <= 1) return partes[0] ?? '';
  return `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}`;
}

/**
 * Lo que no cumple, dicho a ella con la frase del CRM (`faltan[].mensaje`), que es impersonal y sirve en cualquier trato.
 * Sin la frase del CRM, una neutra que no inventa nada. Vacío si nada «no cumple». Pura.
 */
export function noCumpleParaElla(faltan: readonly (FaltanteDato | FaltanteDelCrm)[]): string {
  const frases = faltan.filter(conMensajeAparte).map((f) => {
    const mensaje = 'mensaje' in f && f.mensaje ? f.mensaje.trim() : '';
    if (mensaje) return /[.!?]$/.test(mensaje) ? mensaje : `${mensaje}.`;
    return 'Con la edad registrada no se puede apartar el cupo: revisa el dato con ella.';
  });
  return [...new Set(frases)].join(' ');
}

/**
 * Lo que falta para apartar, como frase para ella: « Para apartarlo me falta tu nombre. Para apartarlo me falta tu edad.»
 * (`para`: el comienzo, ya en el trato vigente). Vacío si no falta nada. Pura.
 */
export function pedirFaltantesParaElla(faltan: readonly (FaltanteDato | FaltanteDelCrm)[], tono: TonoVigente, para: string): string {
  const lista = faltantesParaElla(faltan, tono);
  const noCumple = noCumpleParaElla(faltan);
  return `${lista ? ` ${para} me falta ${lista}.` : ''}${noCumple ? ` ${noCumple}` : ''}`;
}

/** Lo que falta según el CRM (`faltan` de la ficha: los «Datos para agendar» configurables). */
export interface FaltanteDelCrm {
  campo: string;
  motivo: 'falta' | 'no_cumple';
  mensaje: string | null;
}
const DEL_CUPO = new Set(['diaPreferido', 'horaPreferida']);
const ESTANDAR = new Set(['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'servicioInteres']);

/**
 * La política local más lo que el CRM dice que falta: los campos propios del negocio y lo que no cumple su validación,
 * con su mensaje. Lo estándar lo decide el registro de esta conversación (el CRM puede ir un paso atrás); el día y la hora
 * los trae el cupo. Pura.
 */
export function faltanConElCrm(local: readonly (FaltanteDato | FaltanteDelCrm)[], delCrm: readonly FaltanteDelCrm[]): (FaltanteDato | FaltanteDelCrm)[] {
  // Si el CRM dice por qué un campo no cumple, su mensaje reemplaza al local.
  local = local.map((l) => delCrm.find((f) => f.campo === l.campo && f.motivo === 'no_cumple' && f.mensaje) ?? l) as FaltanteDato[];
  const extra = delCrm.filter((f) => !DEL_CUPO.has(f.campo) && (!ESTANDAR.has(f.campo) || f.motivo === 'no_cumple') && !local.some((l) => l.campo === f.campo || (l.campo === 'servicio' && f.campo === 'servicioInteres')));
  return [...local, ...extra];
}

/** La política, en una línea, para el modelo y para el revisor (los dos ven la misma). */
export const POLITICA_DATOS =
  'Datos para agendar (obligatorios antes de apartar un cupo o de pasar a una persona): nombre y apellido (uno de cada basta), tipo y número de documento, edad en número (si ya dijo su edad no se pregunta más; si no cumple, se explica con el mensaje del CRM) y el servicio de interés, de los del catálogo («Asesoría» sola no lo es). Cuando quiere agendar o pide una persona, se piden con amabilidad (los horarios se pueden mostrar a la vez). Excepción: riesgo vital o urgencia, sin pedir datos.';
