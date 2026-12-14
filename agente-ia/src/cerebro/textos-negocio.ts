/*
 * ─── R17: lo de negocio que estaba escrito en el código, leído del CRM ────────────────────────────────────────────
 *
 * «no quiero más lógica quemada en código ni prompts, ni skills, ni tono, ni reglas,
 * ni servicios». Lo que dice CÓMO ATIENDE EL NEGOCIO (cómo presenta las opciones, qué dice del precio de un
 * servicio, qué hace si insiste en un precio, cuándo pasa a una persona, qué le dice al pasarla y qué hace mientras
 * nadie del equipo la atiende) se edita en «Inteligencia artificial › Comportamiento» (`comportamiento.*`, migración 081).
 *
 * Cada texto va EN EL MISMO SITIO donde iba el texto fijo (el prefijo, la descripción de pasar_a_asesora o una línea del
 * ESTADO): con la siembra de la 081, que copió los textos literales, el prompt es el mismo byte a byte
 * (`test/r17-reglas-al-crm.test.ts`, contra `test/r17-prompt-antes.json`). Lo que decide CUÁNDO va cada línea (que es la
 * segunda vez que pide el precio, que ya se le ofreció una asesora, que hay una nota sin asesora) sigue en el código, como
 * la urgencia de salud, que pasa a una persona siempre y no se puede quitar de la lista.
 *
 * Sin publicar en el CRM, o si nunca se leyó, el texto de `IA_POR_DEFECTO` del contrato (el mismo que sembró la 081): un
 * respaldo, no una segunda fuente. Puro.
 */
import { IA_POR_DEFECTO, MOTIVO_TRASPASO_OBLIGATORIO } from '../comun/contratos';
import type { ConfiguracionIaEfectiva } from '../nucleo/config-ia';
import { conHerramienta, NOTA_EQUIPO } from './frases-herramientas';

/** Los textos de negocio con los que se arma este turno, y de dónde salió cada uno. */
export interface TextosNegocio {
  presentarOpciones: string;
  precioServicio: string;
  insistePrecio: string;
  /** Las situaciones del negocio, sin la urgencia de salud (la añade `motivosConLaObligatoria`). */
  motivosTraspaso: readonly string[];
  alPasarAPersona: string;
  trasTraspaso: string;
  alVolverDePersona: string;
  /** «Si pide una promoción que no está vigente» (va en `H-REGLA-PROMOCIONES` y en la corrección del verificador). */
  promocionNoVigente: string;
  /** Los campos que vinieron publicados en el CRM (los demás son el valor por defecto). */
  delCrm: readonly CampoTextoNegocio[];
}

export const CAMPOS_TEXTOS_NEGOCIO = ['presentarOpciones', 'precioServicio', 'insistePrecio', 'motivosTraspaso', 'alPasarAPersona', 'trasTraspaso', 'alVolverDePersona', 'promocionNoVigente'] as const;
export type CampoTextoNegocio = (typeof CAMPOS_TEXTOS_NEGOCIO)[number];

/** Cómo se llama cada campo en el panel (para «Qué ve el agente»). */
export const NOMBRE_TEXTO_NEGOCIO: Readonly<Record<CampoTextoNegocio, string>> = {
  presentarOpciones: 'Cómo presenta las opciones',
  precioServicio: 'Precio de un servicio',
  insistePrecio: 'Si insiste en un precio',
  motivosTraspaso: 'Cuándo pasa a una persona',
  alPasarAPersona: 'Qué le dice al pasarla',
  trasTraspaso: 'Mientras nadie del equipo la atiende',
  alVolverDePersona: 'Al volver de una persona',
  promocionNoVigente: 'Si pide una promoción que no está vigente',
};

/**
 * el traspaso es interno (nota privada y asignación): la IA no se lo anuncia.
 * Es lo que se le dice al modelo «al pasarla», en lugar de lo que sembró el CRM.
 */
export const AL_PASAR_INTERNO = IA_POR_DEFECTO.comportamiento.alPasarAPersona;
/** Lo que sembraron la 081, la 082 y la 084 en «Qué le dice al pasarla» (la 135 los cambia en el CRM; esto cubre hasta que corra). */
const AL_PASAR_SEMBRADOS: ReadonlySet<string> = new Set([
  'dile que su pedido quedó para el equipo (sin prometer contacto) y sigue atendiéndola.',
  'dile qué sigue, sin prometer contacto ni decir quién ni cuándo: su caso quedó con el equipo del negocio con el resumen de lo que contó, el equipo lo revisa en su horario de atención y lo que ella agregue por este chat queda en su caso; y sigue atendiéndola.',
  'dile qué sigue: su caso quedó con el equipo del negocio con el resumen de lo que contó; cuándo lo revisa el equipo, con la línea «equipo del negocio» del ESTADO (ahora, en su horario de hoy, o el día y la hora en que abre), sin prometer que la llamarán ni una hora exacta de respuesta; que lo que agregue por este chat queda en su caso; y sigue atendiéndola.',
]);

/** Los textos de este turno: lo publicado en el CRM y, en lo que no esté, el valor por defecto. Pura. */
export function textosNegocio(config: ConfiguracionIaEfectiva | null | undefined): TextosNegocio {
  const c = config?.comportamiento;
  const def = { ...IA_POR_DEFECTO.comportamiento, alPasarAPersona: AL_PASAR_INTERNO };
  const delCrm: CampoTextoNegocio[] = [];
  const texto = (campo: Exclude<CampoTextoNegocio, 'motivosTraspaso'>): string => {
    const v = c?.[campo];
    // lo que sembraron la 081, la 082 y la 084 en «Qué le dice al pasarla» anunciaba el traspaso; sin editar por la
    // negocio, vale el texto nuevo.
    if (campo === 'alPasarAPersona' && typeof v === 'string' && AL_PASAR_SEMBRADOS.has(v.trim())) return AL_PASAR_INTERNO;
    if (typeof v === 'string' && v.trim()) {
      delCrm.push(campo);
      return v.trim();
    }
    return def[campo];
  };
  const lista = Array.isArray(c?.motivosTraspaso) ? c!.motivosTraspaso!.map((m) => m.trim()).filter(Boolean) : [];
  if (lista.length) delCrm.push('motivosTraspaso');
  return {
    presentarOpciones: texto('presentarOpciones'),
    precioServicio: texto('precioServicio'),
    insistePrecio: texto('insistePrecio'),
    motivosTraspaso: lista.length ? lista : def.motivosTraspaso,
    alPasarAPersona: texto('alPasarAPersona'),
    trasTraspaso: texto('trasTraspaso'),
    alVolverDePersona: texto('alVolverDePersona'),
    promocionNoVigente: texto('promocionNoVigente'),
    delCrm,
  };
}

/** Los de por defecto (sin CRM): los de `IA_POR_DEFECTO`. */
export const TEXTOS_NEGOCIO_POR_DEFECTO: TextosNegocio = textosNegocio(null);

/** Sin el punto final (la frase sigue en el código: «…, (ofreceAsesora: true).»). Pura. */
const sinPunto = (t: string) => t.replace(/[.\s]+$/u, '');
/** «a», «a o b», «a, b o c». Pura. */
const enLista = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} o ${xs.at(-1)}` : (xs[0] ?? ''));

/** Las situaciones del negocio más la urgencia de salud, que pasa siempre. Pura. */
export function motivosConLaObligatoria(t: Pick<TextosNegocio, 'motivosTraspaso'>): string[] {
  const sin = t.motivosTraspaso.filter((m) => m.toLowerCase() !== MOTIVO_TRASPASO_OBLIGATORIO);
  return [...sin, MOTIVO_TRASPASO_OBLIGATORIO];
}

/** La descripción de pasar_a_asesora con las situaciones del negocio (lo demás es el contrato de la herramienta). Pura. */
export function descripcionPasarAAsesora(t: Pick<TextosNegocio, 'motivosTraspaso'>): string {
  return `Deja el caso al equipo con una nota (${enLista(motivosConLaObligatoria(t))}). Facturas, certificados o controles también. Solo con motivo agenda u otra_persona exige los datos, todos juntos; con otro motivo pasa ya, sin pedírselos. Tú sigues atendiéndola.`;
}

/*
 * Las líneas del ESTADO de cada situación. El código decide cuándo van (estado.ts, `bloqueEstado`); el texto de qué hacer es
 * del negocio. Lo que nombra herramientas y motivos (pasar_a_asesora con motivo pide_persona, ofreceAsesora) es la
 * estructura y queda aquí.
 */

/** Pidió una persona, se le pidieron los datos y la vuelve a pedir: los datos se piden una vez). */
export function lineaPersonaInsiste(t: Pick<TextosNegocio, 'alPasarAPersona'>): string {
  return `en su mensaje anterior ya pidió una persona (y se le pidieron los datos): si vuelve a pedirla, pasar_a_asesora con motivo pide_persona YA, sin volver a pedir los datos; ${t.alPasarAPersona}`;
}

/** Se le ofreció una asesora porque insistía en algo que no se le puede dar. */
export function lineaAsesoraOfrecida(t: Pick<TextosNegocio, 'alPasarAPersona'>): string {
  return `le ofreciste pasarla con una asesora: si acepta o vuelve a insistir, pasar_a_asesora YA (motivo insiste; pide_persona solo si lo que pidió es una persona), sin volver a pedirle lo que ya dio; ${t.alPasarAPersona}`;
}

/** Pidió un precio que no se le dio en el turno anterior (R15). */
export function lineaPrecioSinDar(t: Pick<TextosNegocio, 'insistePrecio'>): string {
  return `en su mensaje anterior pidió un precio que no le diste: si vuelve a pedirlo, ${sinPunto(t.insistePrecio)} (ofreceAsesora: true).`;
}

/**
 * La conversación ya tiene una nota para el equipo y ninguna asesora la tomó. R18 (batería 24 y 36: «no puedo decirte quién
 * ni cuándo», una y otra vez, sin decirle qué sigue): si pregunta qué sigue, lo de «Qué le dice al pasarla».
 */
export function lineaTrasTraspaso(t: Pick<TextosNegocio, 'trasTraspaso' | 'alPasarAPersona'>, motivo: string | null): string {
  // R19 (batería sobre 4d5e8587: 03, 10, 36 y 38, el mismo «tu caso ya quedó con el equipo…» en cada respuesta): qué sigue
  // se dice una vez; después, lo nuevo.
  return `nota al equipo: esta conversación ya tiene una nota para el equipo${motivo ? ` (motivo: ${motivo})` : ''} y ninguna asesora ha tomado el control: ${conHerramienta(t.trasTraspaso, NOTA_EQUIPO)} Si pregunta qué sigue: ${t.alPasarAPersona} Si ya se lo dijiste, no lo repitas con las mismas palabras: responde lo nuevo que pregunte.`;
}

/**
 * (producción, conversación 3441): el primer turno después de que una persona del equipo devolvió la
 * conversación a la IA. El traspaso anterior quedó atendido; qué hace ahora es del negocio («Al volver de una persona»).
 */
export function lineaVueltaDePersona(t: Pick<TextosNegocio, 'alVolverDePersona'>): string {
  return `vuelta de una persona: ${t.alVolverDePersona}`;
}
