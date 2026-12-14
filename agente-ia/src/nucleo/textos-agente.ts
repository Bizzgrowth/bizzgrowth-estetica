/**
 * Lo que el agente dice o cuenta y que edita el negocio en «Inteligencia artificial» del CRM (borrador → publicar):
 *
 *  · «Mensajes fijos»: lo que sale tal cual hacia el cliente sin pasar por el modelo (el acuse tras pasarla al equipo, el
 *    agradecimiento por una foto, un documento o un comprobante, el pedido de reenviar un archivo, lo que queda si se quita
 *    el anuncio del traspaso, el cierre del cupo apartado…) y cómo pide cada dato para agendar;
 *  · de «Comportamiento»: la nota de cuando ella no eligió el servicio, la regla 6 («Agendar») del modo de respaldo,
 *    los límites de naturalidad (cada cuántos mensajes ofrece agendar, el largo de los mensajes) y en qué vez que pide un
 *    precio no publicado le ofrece una asesora y en cuál la pasa;
 *  · de «Comportamiento», la nota interna cuando la pasa a una persona porque pidió una promoción que no le aplica
 *    (`notaPromocionNoAplica`, con `{promocion}` y `{porque}`, que arma el CRM).
 *
 * Se toma de lo PUBLICADO, renovado en caliente cada vez que `ConfiguracionIaEnCaliente` lee una versión nueva (y, si el CRM
 * no responde, la última leída, que esa clase guarda en caché). Sin leer nunca el CRM, los valores de siempre
 * (`IA_POR_DEFECTO` del contrato, los mismos que siembra la 176): el agente nunca se queda sin texto.
 *
 * Lo que es protección queda en el código y no se puede editar: cuándo sale cada mensaje, que ninguno anuncie el traspaso
 * (un texto del CRM que lo anuncie se descarta y vale el de siempre), que las plantillas del cupo lleven el día y la hora, y
 * todo lo de seguridad (diagnósticos, menores, urgencias, intentos de manipular a la IA).
 *
 * «Probar» con el borrador corre dentro de `conTextosDelAgente`, que usa los del borrador solo en ese turno. Pura salvo el
 * estado del módulo.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CAMPOS_EXIGIDOS_IA, IA_POR_DEFECTO, LIMITES_IA, MARCADORES_MENSAJE_FIJO, notaPromocionNoAplicaValida, TEXTOS_MENSAJES_FIJOS, type CampoExigidoIa, type MensajesFijosIa, type PedirDatoIa, type TextoMensajeFijo } from '../comun/contratos';
import { anunciaTraspaso } from '../turnos/sin-anunciar';

/** Los mensajes fijos efectivos (cada uno con su valor). */
export type MensajesFijos = { readonly [K in TextoMensajeFijo]: string } & { readonly graciasComprobante: readonly string[]; readonly pedirDatos: Readonly<Record<CampoExigidoIa, PedirDatoIa>> };

export interface TextosDelAgente {
  mensajes: MensajesFijos;
  /** Sin la parte de la herramienta (`eligioElla`) ni la verificación, que pone el código. */
  eligeServicio: string;
  /** La regla 6 del modo de respaldo, sin «6. Agendar:». */
  reglaAgendar: { conAgenda: string; conAsesora: string; sinAgenda: string; corta: string };
  naturalidad: { ofertaCadaMensajes: number; largoPrimerMensaje: number; largoMensaje: number; largoInformacion: number };
  precio: { ofreceAsesoraEn: number; pasaEn: number };
  /** La nota interna si pide una promoción que no le aplica (plantilla con `{promocion}` y `{porque}`). */
  notaPromocionNoAplica: string;
}

/** Lo que el agente lee de la configuración publicada para esto (un subconjunto de `ConfiguracionIaEfectiva`). */
export interface FuenteTextosDelAgente {
  origen?: 'crm' | 'cache' | 'por_defecto';
  comportamiento?: {
    eligeServicio?: string | null;
    reglaAgendarConAgenda?: string | null;
    reglaAgendarConAsesora?: string | null;
    reglaAgendarSinAgenda?: string | null;
    reglaAgendarCorta?: string | null;
    ofertaCadaMensajes?: number | null;
    largoPrimerMensaje?: number | null;
    largoMensaje?: number | null;
    largoInformacion?: number | null;
    precioOfreceAsesoraEn?: number | null;
    precioPasaEn?: number | null;
    notaPromocionNoAplica?: string | null;
  } | null;
  mensajesFijos?: Partial<MensajesFijosIa> | null;
}

const D = IA_POR_DEFECTO;
const C = D.comportamiento;

/** Los de siempre (sin CRM). */
export const TEXTOS_AGENTE_POR_DEFECTO: Readonly<TextosDelAgente> = Object.freeze({
  mensajes: D.mensajesFijos,
  eligeServicio: C.eligeServicio,
  reglaAgendar: { conAgenda: C.reglaAgendarConAgenda, conAsesora: C.reglaAgendarConAsesora, sinAgenda: C.reglaAgendarSinAgenda, corta: C.reglaAgendarCorta },
  naturalidad: { ofertaCadaMensajes: C.ofertaCadaMensajes, largoPrimerMensaje: C.largoPrimerMensaje, largoMensaje: C.largoMensaje, largoInformacion: C.largoInformacion },
  precio: { ofreceAsesoraEn: C.precioOfreceAsesoraEn, pasaEn: C.precioPasaEn },
  notaPromocionNoAplica: C.notaPromocionNoAplica,
});

/** Los mensajes que nunca pueden anunciar el traspaso (es interno): si lo anuncian, vale el de siempre. */
const SIN_ANUNCIO: ReadonlySet<TextoMensajeFijo> = new Set(['acuseTraspaso', 'graciasFoto', 'graciasDocumento', 'reenviarArchivo', 'sinElAnuncio', 'sinElAnuncioSinNota', 'datosRecibidos', 'citaYaConfirmada', 'queTratamiento']);

const texto = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const entero = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** ¿La plantilla lleva sus marcadores obligatorios y ninguno de más? Pura. */
function plantillaValida(clave: TextoMensajeFijo, t: string): boolean {
  const marcas = MARCADORES_MENSAJE_FIJO[clave];
  const usados = [...t.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
  if (!marcas) return usados.length === 0;
  const validos = [...marcas.obligatorios, ...marcas.opcionales];
  return usados.every((m) => validos.includes(m)) && marcas.obligatorios.every((m) => usados.includes(m));
}

/**
 * «Mensajes fijos» con lo publicado y, en lo que falta o no vale, el de siempre. Lo que no vale (anuncia el traspaso, una
 * plantilla sin `{cuando}`) se avisa y se descarta. Pura salvo `avisar`.
 */
export function mensajesFijosDe(fila: Partial<MensajesFijosIa> | null | undefined, avisar: (t: string) => void = () => undefined): MensajesFijos {
  const d = D.mensajesFijos;
  const max = LIMITES_IA.mensajeFijo.max;
  const salida = { ...d } as Record<TextoMensajeFijo, string>;
  for (const clave of TEXTOS_MENSAJES_FIJOS) {
    const t = texto(fila?.[clave], max);
    if (t === null) continue;
    if (SIN_ANUNCIO.has(clave) && anunciaTraspaso(t)) {
      avisar(`ia.mensajesFijos.${clave} anuncia el traspaso (es interno): se usa el de siempre.`);
      continue;
    }
    if (!plantillaValida(clave, t)) {
      avisar(`ia.mensajesFijos.${clave} no trae los marcadores que necesita: se usa el de siempre.`);
      continue;
    }
    salida[clave] = t;
  }
  const variantes = Array.isArray(fila?.graciasComprobante)
    ? fila!.graciasComprobante!.map((v) => texto(v, LIMITES_IA.graciasComprobante.largo)).filter((v): v is string => v !== null && !anunciaTraspaso(v)).slice(0, LIMITES_IA.graciasComprobante.max)
    : [];
  const pedirDatos = Object.fromEntries(
    CAMPOS_EXIGIDOS_IA.map((campo) => {
      const crudo = (fila?.pedirDatos as Record<string, Partial<PedirDatoIa> | undefined> | null | undefined)?.[campo];
      const base = d.pedirDatos[campo];
      const de = (k: keyof PedirDatoIa) => texto(crudo?.[k], LIMITES_IA.pedirDato.max) ?? base[k];
      return [campo, { modelo: de('modelo'), tu: de('tu'), usted: de('usted'), neutro: de('neutro') }];
    }),
  ) as Record<CampoExigidoIa, PedirDatoIa>;
  return { ...salida, graciasComprobante: variantes.length ? variantes : d.graciasComprobante, pedirDatos };
}

/** Todo lo de este módulo con lo publicado; cada campo sin valor (o que no vale), el de siempre. Pura salvo `avisar`. */
export function textosDelAgenteDe(fuente: FuenteTextosDelAgente | null | undefined, avisar: (t: string) => void = () => undefined): TextosDelAgente {
  if (!fuente || fuente.origen === 'por_defecto') return TEXTOS_AGENTE_POR_DEFECTO;
  const c = fuente.comportamiento ?? {};
  const s = LIMITES_IA.textoSituacion.max;
  const l = LIMITES_IA.reglaAgendar.max;
  const lm = LIMITES_IA.largoMensaje;
  const pi = LIMITES_IA.precioInsistencia;
  const def = TEXTOS_AGENTE_POR_DEFECTO;
  let ofrece = entero(c.precioOfreceAsesoraEn, pi.min, pi.max) ?? def.precio.ofreceAsesoraEn;
  let pasa = entero(c.precioPasaEn, pi.min, pi.max) ?? def.precio.pasaEn;
  if (pasa <= ofrece) {
    // Pasarla sin habérsela ofrecido antes no vale: el conteo de siempre.
    avisar('ia.comportamiento.precioPasaEn no es después de precioOfreceAsesoraEn: se usa el conteo de siempre.');
    ofrece = def.precio.ofreceAsesoraEn;
    pasa = def.precio.pasaEn;
  }
  let nota = texto(c.notaPromocionNoAplica, s);
  if (nota !== null && !notaPromocionNoAplicaValida(nota)) {
    avisar('ia.comportamiento.notaPromocionNoAplica no trae {promocion} y {porque}: se usa la de siempre.');
    nota = null;
  }
  return {
    mensajes: mensajesFijosDe(fuente.mensajesFijos, avisar),
    eligeServicio: texto(c.eligeServicio, s) ?? def.eligeServicio,
    reglaAgendar: {
      conAgenda: texto(c.reglaAgendarConAgenda, l) ?? def.reglaAgendar.conAgenda,
      conAsesora: texto(c.reglaAgendarConAsesora, l) ?? def.reglaAgendar.conAsesora,
      sinAgenda: texto(c.reglaAgendarSinAgenda, l) ?? def.reglaAgendar.sinAgenda,
      corta: texto(c.reglaAgendarCorta, l) ?? def.reglaAgendar.corta,
    },
    naturalidad: {
      ofertaCadaMensajes: entero(c.ofertaCadaMensajes, LIMITES_IA.ofertaCadaMensajes.min, LIMITES_IA.ofertaCadaMensajes.max) ?? def.naturalidad.ofertaCadaMensajes,
      largoPrimerMensaje: entero(c.largoPrimerMensaje, lm.min, lm.max) ?? def.naturalidad.largoPrimerMensaje,
      largoMensaje: entero(c.largoMensaje, lm.min, lm.max) ?? def.naturalidad.largoMensaje,
      largoInformacion: entero(c.largoInformacion, lm.min, lm.max) ?? def.naturalidad.largoInformacion,
    },
    precio: { ofreceAsesoraEn: ofrece, pasaEn: pasa },
    notaPromocionNoAplica: nota ?? def.notaPromocionNoAplica,
  };
}

const estado: { actual: TextosDelAgente } = { actual: TEXTOS_AGENTE_POR_DEFECTO };
const delTurno = new AsyncLocalStorage<TextosDelAgente>();

/** Los vigentes: los del turno de «Probar» si corre uno; si no, los últimos publicados que leyó el agente (o los de siempre). */
export function textosDelAgente(): TextosDelAgente {
  return delTurno.getStore() ?? estado.actual;
}

/** Los renueva con lo publicado (solo lo hace `ConfiguracionIaEnCaliente` con la PUBLICADA, nunca con un borrador). */
export function aplicarTextosDelAgente(fuente: FuenteTextosDelAgente | null | undefined, avisar?: (t: string) => void): void {
  estado.actual = textosDelAgenteDe(fuente, avisar);
}

/** Corre `fn` con los textos de `fuente` (el borrador de «Probar»), sin tocar los publicados. */
export function conTextosDelAgente<T>(fuente: FuenteTextosDelAgente | null | undefined, fn: () => T): T {
  return delTurno.run(textosDelAgenteDe(fuente), fn);
}

/** Pruebas: vuelve a los de siempre. */
export function reiniciarTextosDelAgente(): void {
  estado.actual = TEXTOS_AGENTE_POR_DEFECTO;
}

/** Atajo: un mensaje fijo vigente. */
export function mensajeFijo(clave: TextoMensajeFijo): string {
  return textosDelAgente().mensajes[clave];
}
