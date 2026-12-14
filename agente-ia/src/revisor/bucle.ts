import type { VeredictoRevisor } from './tipos';

/*
 * S2b: el BUCLE de revisión.
 *
 *   generar → ¿mensajes nuevos? → revisar → ok → ¿mensajes nuevos? → enviar
 *                                   │ no ok
 *                                   └→ correcciones → generar (máximo 2 correcciones) → si sigue mal: RESPUESTA SEGURA
 *
 *  · La candidata vetada NUNCA sale.
 *  · Tras 2 correcciones fallidas sale la respuesta segura del camino actual (la que sigue la conversación: aclara o
 * pregunta lo que falte).: NO se pasa a una asesora por esto; nunca se pasa a una
 *    persona sin nombre y apellido, tipo y número de documento y edad.
 *  · Sin veredicto del revisor (plazo, error, basura): como hoy con el validador apagado (`comoApagado`).
 *  · Si llegaron mensajes nuevos de la persona mientras se generaba (antes de revisar o antes de enviar), la candidata se
 *    descarta y se genera otra con el tramo ampliado (como mucho `maxReinicios` veces; después sigue con lo que tiene y
 *    lo nuevo lo responde su propio turno).
 * Genérico en la candidata: lo usan el camino actual (`Redaccion`) y el cerebro con herramientas.
 */

/** Un mensaje de la persona que llegó mientras se generaba la respuesta. */
export interface MensajeNuevo {
  id?: string;
  texto: string;
}

/** Lo que recibe `generar` en cada vuelta. */
export interface Intento {
  /** 0 en la primera generación. */
  numero: number;
  /** Por qué se genera: la primera vez, tras un rechazo del revisor o porque llegaron mensajes nuevos. */
  motivo: 'primera' | 'correccion' | 'mensajes_nuevos';
  /** El veredicto que pide corregir (solo con `motivo: 'correccion'`). */
  veredicto: VeredictoRevisor | null;
  /** Todas las correcciones pedidas desde el último cambio de tramo (para no volver a un error ya corregido). */
  correccionesAnteriores: readonly string[];
  /** Los mensajes nuevos absorbidos hasta ahora (el tramo actual ampliado = el de antes + estos). */
  mensajesNuevos: readonly MensajeNuevo[];
}

export interface OpcionesBucle<C> {
  /** Correcciones como mucho (por defecto 2): hasta 3 generaciones por tramo. */
  maxCorrecciones?: number;
  /** Regeneraciones por mensajes nuevos como mucho (por defecto 2). */
  maxReinicios?: number;
  /** La respuesta segura del camino actual (nunca la vetada). `ultima`: la última candidata, vetada o nula. */
  respuestaSegura: (motivo: 'rechazada' | 'sin_generacion' | 'plazo', info: { ultima: C | null; veredicto: VeredictoRevisor | null }) => C | Promise<C>;
  /** Sin veredicto del revisor: la candidata como saldría con el validador apagado (con los recortes de hoy). */
  comoApagado: (candidata: C) => C | Promise<C>;
  /** Los mensajes de la persona llegados desde que empezó el turno (los ya vistos se ignoran). Si falla, ninguno. */
  mensajesNuevos?: () => Promise<readonly MensajeNuevo[]> | readonly MensajeNuevo[];
  /** El plazo del turno: vencido, no se genera ni se revisa más. */
  plazo?: AbortSignal;
}

export interface ResultadoBucle<C> {
  salida: C;
  como: 'aprobada' | 'sin_revisor' | 'segura';
  generaciones: number;
  correcciones: number;
  reinicios: number;
  veredictos: VeredictoRevisor[];
  /** Los mensajes nuevos que quedaron respondidos en esta salida (quien llama los marca como respondidos). */
  mensajesNuevos: MensajeNuevo[];
  /** Lo que los veredictos pidieron corregir en los datos, en claro (el último gana). Para el código, nunca al log. */
  datosCorregidos: VeredictoRevisor['datosCorregidosEnClaro'];
  /** Marcas para la traza del turno (sin datos personales). */
  flags: string[];
}

export const FLAG_REVISOR_OK = 'revisor:ok';
export const FLAG_REVISOR_SIN_RESPUESTA = 'revisor:sin_respuesta';
export const FLAG_REVISOR_REGENERADA = 'revisor:regenerada';
export const FLAG_REVISOR_SEGURA = 'revisor:segura';
export const FLAG_REVISOR_MENSAJES_NUEVOS = 'revisor:mensajes_nuevos';
export const FLAG_REVISOR_NUEVOS_SIN_ABSORBER = 'revisor:mensajes_nuevos_sin_absorber';
/** `revisor:rechazo:codigo:no_responde+repite` (quién lo vio: código o modelo, y los códigos). */
export const PREFIJO_REVISOR_RECHAZO = 'revisor:rechazo:';

export async function bucleDeRevision<C>(
  generar: (intento: Intento) => Promise<C | null>,
  revisar: (candidata: C, intento: Intento) => Promise<VeredictoRevisor | null>,
  opciones: OpcionesBucle<C>,
): Promise<ResultadoBucle<C>> {
  const maxCorrecciones = opciones.maxCorrecciones ?? 2;
  const maxReinicios = opciones.maxReinicios ?? 2;
  const flags: string[] = [];
  const veredictos: VeredictoRevisor[] = [];
  const nuevos: MensajeNuevo[] = [];
  const vistos = new Set<string>();
  let datosCorregidos: VeredictoRevisor['datosCorregidosEnClaro'] = {};
  let generaciones = 0;
  let correcciones = 0;
  let reinicios = 0;
  let correccionesAnteriores: string[] = [];
  let intento: Intento = { numero: 0, motivo: 'primera', veredicto: null, correccionesAnteriores: [], mensajesNuevos: [] };

  const fin = (salida: C, como: ResultadoBucle<C>['como']): ResultadoBucle<C> => ({
    salida,
    como,
    generaciones,
    correcciones,
    reinicios,
    veredictos,
    mensajesNuevos: [...nuevos],
    datosCorregidos,
    flags,
  });
  const segura = async (motivo: 'rechazada' | 'sin_generacion' | 'plazo', ultima: C | null, veredicto: VeredictoRevisor | null) => {
    flags.push(FLAG_REVISOR_SEGURA);
    return fin(await opciones.respuestaSegura(motivo, { ultima, veredicto }), 'segura');
  };
  /** ¿Llegó algo nuevo? Lo nuevo se suma a `nuevos`. Nunca lanza. */
  const llegaronNuevos = async (): Promise<boolean> => {
    if (!opciones.mensajesNuevos) return false;
    let lista: readonly MensajeNuevo[];
    try {
      lista = await opciones.mensajesNuevos();
    } catch {
      return false;
    }
    let hay = false;
    for (const m of lista) {
      const clave = m.id !== undefined ? `id:${m.id}` : `texto:${m.texto.trim()}`;
      if (!m.texto.trim() || vistos.has(clave)) continue;
      vistos.add(clave);
      nuevos.push(m);
      hay = true;
    }
    return hay;
  };
  /** Tras mensajes nuevos: otra generación con el tramo ampliado, o `false` si ya no quedan reinicios. */
  const reiniciar = (): boolean => {
    if (reinicios >= maxReinicios) {
      if (!flags.includes(FLAG_REVISOR_NUEVOS_SIN_ABSORBER)) flags.push(FLAG_REVISOR_NUEVOS_SIN_ABSORBER);
      return false;
    }
    reinicios += 1;
    if (!flags.includes(FLAG_REVISOR_MENSAJES_NUEVOS)) flags.push(FLAG_REVISOR_MENSAJES_NUEVOS);
    correccionesAnteriores = [];
    intento = { numero: generaciones, motivo: 'mensajes_nuevos', veredicto: null, correccionesAnteriores: [], mensajesNuevos: [...nuevos] };
    return true;
  };

  for (;;) {
    if (opciones.plazo?.aborted) return segura('plazo', null, null);
    const candidata = await generar(intento).catch(() => null);
    generaciones += 1;
    if (candidata === null) return segura('sin_generacion', null, intento.veredicto);
    if ((await llegaronNuevos()) && reiniciar()) continue;

    const veredicto = await revisar(candidata, intento).catch(() => null);
    if (veredicto === null) {
      flags.push(FLAG_REVISOR_SIN_RESPUESTA);
      return fin(await opciones.comoApagado(candidata), 'sin_revisor');
    }
    veredictos.push(veredicto);
    if (veredicto.ok) {
      // Justo antes de enviar: lo que llegó mientras se revisaba.
      if ((await llegaronNuevos()) && reiniciar()) continue;
      if (generaciones > 1 && correcciones > 0) flags.push(FLAG_REVISOR_REGENERADA);
      flags.push(FLAG_REVISOR_OK);
      return fin(candidata, 'aprobada');
    }
    flags.push(`${PREFIJO_REVISOR_RECHAZO}${veredicto.origen}:${[...new Set(veredicto.problemas.map((p) => p.codigo))].join('+') || 'sin_codigo'}`);
    datosCorregidos = { ...datosCorregidos, ...veredicto.datosCorregidosEnClaro };
    if (correcciones >= maxCorrecciones || opciones.plazo?.aborted) return segura(opciones.plazo?.aborted ? 'plazo' : 'rechazada', candidata, veredicto);
    correcciones += 1;
    const anteriores = [...correccionesAnteriores];
    correccionesAnteriores = [...new Set([...correccionesAnteriores, ...veredicto.correcciones])];
    intento = { numero: generaciones, motivo: 'correccion', veredicto, correccionesAnteriores: anteriores, mensajesNuevos: [...nuevos] };
  }
}
