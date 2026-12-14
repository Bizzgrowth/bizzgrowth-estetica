import {
  NOMBRE_NIVEL_DISPARADOR,
  NOMBRE_ORIGEN_DISPARADOR,
  NOMBRE_VALOR_DATO_REGLA,
  PERSONA_DATO_REGLA,
  cumpleCondicionExtra,
  diasEnPalabras,
  esProgramada,
  fraseAccion,
  fraseCondicionExtra,
  fraseProgramacion,
  instanteEnPalabras,
  plazoEnPalabras,
  proximaCorrida,
  unirFrase,
  type AccionDisparadorValidada,
  type DisparadorValidado,
  type HechosCondicion,
  type NivelLead,
  type PasoSimulacionVista,
} from '../../comun/contratos';

/**
 * «Probar con una persona» (pura): qué haría una regla con esta persona hoy, sin ejecutar nada. Mira lo mismo que el
 * motor (`disparadores.ts`, `motor-disparadores.ts`): el «cuándo», las condiciones de «y además» y, de cada acción, si
 * se podría hacer. Solo nombres de etapas, etiquetas y la frase de la regla: nunca el texto del cliente.
 */

const HORA = 3_600_000;

/** Lo que se sabe de la persona al probar. Tiempos en ms epoch. */
export interface HechosSimulacion {
  nombre: string;
  tipo: 'lead' | 'cliente';
  posicion: { etapaId: string; etapaNombre: string; pipelineNombre: string; movidoEn: number } | null;
  /** Su conversación más reciente en Chatwoot (de la lectura del CRM). */
  conversacion: {
    abierta: boolean;
    etiquetas: readonly string[];
    ultimoEntrante: number | null;
    ultimoNegocio: number | null;
    anuncio: boolean;
  } | null;
  /** Del lead: su temperatura y su canal. */
  lead: { nivel: NivelLead | null; canal: string | null } | null;
  /** Su asesora activa (la del lead; de un cliente, la del lead del que vino), su estado y, de un cliente, su trato. */
  asesora?: { id: string; nombre: string } | null;
  estado?: string | null;
  trato?: string | null;
}

/** Los nombres de las personas y equipos del CRM que usan las acciones (asignar, tarea). */
export interface NombresSimulacion {
  personas: ReadonlyMap<string, string>;
  equipos: ReadonlyMap<string, string>;
}

/** El nombre de cada etapa y el tipo de persona de su pipeline (para mover). */
export type EtapasSimulacion = ReadonlyMap<string, { nombre: string; tipoPersona: 'lead' | 'cliente' }>;

/** «2 días y 3 horas», «5 horas», «menos de una hora». */
export function duracionEnPalabras(ms: number): string {
  const horas = Math.floor(ms / HORA);
  if (horas < 1) return 'menos de una hora';
  const dias = Math.floor(horas / 24);
  const resto = horas % 24;
  if (dias === 0) return horas === 1 ? '1 hora' : `${horas} horas`;
  const d = dias === 1 ? '1 día' : `${dias} días`;
  return resto === 0 ? d : `${d} y ${resto === 1 ? '1 hora' : `${resto} horas`}`;
}

type Cuando = { estado: 'si' | 'no' | 'espera' | 'info'; texto: string };

function evaluarCuando(d: DisparadorValidado, h: HechosSimulacion, etapas: EtapasSimulacion, ahora: number): Cuando {
  if (esProgramada(d.condicion) && d.programada) {
    const proxima = proximaCorrida(d.programada, ahora);
    return proxima === null
      ? { estado: 'no', texto: 'Ese día y esa hora ya pasaron: la regla no volvería a actuar.' }
      : { estado: 'espera', texto: `${fraseProgramacion(d.programada)}. La próxima vez: ${instanteEnPalabras(proxima)}.` };
  }
  const c = h.conversacion;
  const sinConversacion: Cuando = { estado: 'no', texto: 'No tiene una conversación abierta en Chatwoot: esta regla mira conversaciones.' };
  switch (d.condicion) {
    case 'mensaje':
      return { estado: 'info', texto: `Se cumple cuando escriba ${unirFrase(d.palabras.map(p => `«${p}»`), d.modoPalabras === 'todas' ? 'y' : 'o')}. Las palabras se prueban con «Probar con un texto».` };
    case 'sin_respuesta': {
      if (!c || !c.abierta) return sinConversacion;
      if (c.ultimoNegocio === null || (c.ultimoEntrante !== null && c.ultimoEntrante >= c.ultimoNegocio)) {
        return { estado: 'no', texto: 'El último mensaje es de ella: no está esperando que responda.' };
      }
      const lleva = ahora - c.ultimoNegocio;
      return lleva >= d.horas! * HORA
        ? { estado: 'si', texto: `Lleva ${duracionEnPalabras(lleva)} sin responder (la regla pide ${plazoEnPalabras(d.horas!)}).` }
        : { estado: 'espera', texto: `Lleva ${duracionEnPalabras(lleva)} sin responder: se cumpliría al llegar a ${plazoEnPalabras(d.horas!)}.` };
    }
    case 'sin_atender': {
      if (!c || !c.abierta) return sinConversacion;
      if (c.ultimoEntrante === null || (c.ultimoNegocio !== null && c.ultimoNegocio >= c.ultimoEntrante)) {
        return { estado: 'no', texto: 'Ya le respondieron: no hay un mensaje suyo esperando.' };
      }
      const lleva = ahora - c.ultimoEntrante;
      return lleva >= d.horas! * HORA
        ? { estado: 'si', texto: `Escribió hace ${duracionEnPalabras(lleva)} y nadie le ha respondido (la regla pide ${plazoEnPalabras(d.horas!)}).` }
        : { estado: 'espera', texto: `Escribió hace ${duracionEnPalabras(lleva)}: se cumpliría si nadie le responde en ${plazoEnPalabras(d.horas!)}.` };
    }
    case 'temperatura': {
      if (!c || !c.abierta) return sinConversacion;
      const nivel = h.lead?.nivel ?? null;
      const pedido = NOMBRE_NIVEL_DISPARADOR[d.temperatura!].toLowerCase();
      if (nivel === d.temperatura) return { estado: 'si', texto: `El lead está ${pedido}.` };
      return { estado: 'no', texto: nivel ? `El lead está ${NOMBRE_NIVEL_DISPARADOR[nivel].toLowerCase()}, no ${pedido}.` : 'No tiene temperatura calculada.' };
    }
    case 'origen': {
      if (!c || !c.abierta) return sinConversacion;
      const cumple = d.origen === 'anuncio' ? c.anuncio : h.lead?.canal === d.origen;
      const pedido = NOMBRE_ORIGEN_DISPARADOR[d.origen!];
      return cumple ? { estado: 'si', texto: `Llegó por ${pedido}.` } : { estado: 'no', texto: `No llegó por ${pedido}.` };
    }
    case 'en_etapa': {
      const etapa = etapas.get(d.etapaCondicionId!)?.nombre ?? 'esa etapa';
      if (!h.posicion) return { estado: 'no', texto: `No está en ningún pipeline, así que no está en «${etapa}».` };
      if (h.posicion.etapaId !== d.etapaCondicionId) return { estado: 'no', texto: `Está en «${h.posicion.etapaNombre}», no en «${etapa}».` };
      const lleva = ahora - h.posicion.movidoEn;
      if (d.salvoEtiqueta && c?.etiquetas.includes(d.salvoEtiqueta)) {
        return { estado: 'no', texto: `Está en «${etapa}», pero tiene la etiqueta «${d.salvoEtiqueta}»: no se haría.` };
      }
      return lleva >= d.horas! * HORA
        ? { estado: 'si', texto: `Lleva ${duracionEnPalabras(lleva)} en «${etapa}» (la regla pide ${plazoEnPalabras(d.horas!)}).` }
        : { estado: 'espera', texto: `Lleva ${duracionEnPalabras(lleva)} en «${etapa}»: se cumpliría al llegar a ${plazoEnPalabras(d.horas!)} si sigue ahí.` };
    }
    case 'fecha_hora':
    case 'recurrente':
      return { estado: 'no', texto: 'Falta elegir el día y la hora.' };
  }
}

/** La acción en palabras, con los nombres de etapas, personas y equipos. */
function fraseDe(a: AccionDisparadorValidada, etapas: EtapasSimulacion, nombres: NombresSimulacion): string {
  return fraseAccion(
    {
      tipo: a.tipo,
      etiqueta: a.etiqueta,
      url: a.url,
      usuarioNombre: a.usuarioId ? (nombres.personas.get(a.usuarioId) ?? null) : null,
      equipoCrmNombre: a.equipoCrmId ? (nombres.equipos.get(a.equipoCrmId) ?? null) : null,
      titulo: a.titulo,
      dias: a.dias,
      responsable: a.responsable,
      campo: a.campo,
      valor: a.valor,
    },
    a.etapaId ? etapas.get(a.etapaId)?.nombre : null,
  );
}

/** Asignar, crear una tarea o cambiar un dato: si se podría con esta persona hoy. */
function evaluarAccionNueva(a: AccionDisparadorValidada, h: HechosSimulacion, nombres: NombresSimulacion): PasoSimulacionVista | null {
  if (a.tipo === 'asignar') {
    if (h.tipo !== 'lead') return { estado: 'no', texto: 'Es cliente: la regla asigna asesora solo a leads.' };
    if (a.usuarioId) {
      const nombre = nombres.personas.get(a.usuarioId) ?? 'la persona elegida';
      if (h.asesora?.id.toLowerCase() === a.usuarioId) return { estado: 'info', texto: `Ya la tiene ${nombre}.` };
      return { estado: 'si', texto: `Se la asignaría a ${nombre}${h.conversacion ? ', también su conversación en Chatwoot si nadie más la tiene' : ''}.` };
    }
    if (h.asesora) return { estado: 'no', texto: `Ya tiene asesora (${h.asesora.nombre}): el reparto solo asigna a quien no tiene.` };
    return { estado: 'si', texto: `Se la asignaría a quien menos leads tenga en ese momento del equipo «${nombres.equipos.get(a.equipoCrmId ?? '') ?? '…'}».` };
  }
  if (a.tipo === 'tarea') {
    const de =
      a.responsable === 'persona'
        ? `de ${nombres.personas.get(a.usuarioId ?? '') ?? 'la persona elegida'}`
        : a.responsable === 'equipo'
          ? 'para cualquiera del equipo'
          : h.asesora
            ? `de ${h.asesora.nombre}, su asesora`
            : 'para cualquiera del equipo (no tiene asesora)';
    return { estado: 'si', texto: `Crearía la tarea «${a.titulo}» para ${diasEnPalabras(a.dias)}, ${de}.` };
  }
  if (a.tipo === 'cambiar_dato' && a.campo && a.valor) {
    const para = PERSONA_DATO_REGLA[a.campo];
    if (para !== 'ambos' && para !== h.tipo) return { estado: 'no', texto: para === 'lead' ? 'Es cliente: ese dato es de los leads.' : 'Es lead: ese dato es de los clientes.' };
    const valor = NOMBRE_VALOR_DATO_REGLA[a.valor] ?? a.valor;
    switch (a.campo) {
      case 'quitar_etiqueta':
        if (!h.conversacion) return { estado: 'no', texto: 'No tiene conversación en Chatwoot.' };
        return h.conversacion.etiquetas.includes(a.valor)
          ? { estado: 'si', texto: `Le quitaría la etiqueta «${a.valor}».` }
          : { estado: 'info', texto: `No tiene la etiqueta «${a.valor}».` };
      case 'temperatura':
        return h.lead?.nivel === a.valor
          ? { estado: 'info', texto: `Ya está ${valor.toLowerCase()}.` }
          : { estado: 'si', texto: `Su temperatura pasaría a ${valor.toLowerCase()} y quedaría fija (con «Volver a automática» se suelta).` };
      case 'estado_lead':
        if (h.estado === 'convertido') return { estado: 'no', texto: 'Ya es cliente: su estado de lead no se cambia.' };
        return h.estado === a.valor ? { estado: 'info', texto: `Ya está en «${valor}».` } : { estado: 'si', texto: `Su estado pasaría a «${valor}».` };
      case 'estado_cliente':
        if (h.estado === 'no_contactar') return { estado: 'no', texto: 'Pidió que no la contacten: su estado no lo cambia una regla.' };
        return h.estado === a.valor ? { estado: 'info', texto: `Ya está en «${valor}».` } : { estado: 'si', texto: `Su estado pasaría a «${valor}».` };
      case 'trato':
        if (h.trato === 'no_escribir') return { estado: 'no', texto: 'Pidió que no se le escriba: su trato no lo cambia una regla.' };
        return h.trato === a.valor ? { estado: 'info', texto: `Ya se le habla «${valor}».` } : { estado: 'si', texto: `Se le hablaría «${valor}».` };
    }
  }
  return null;
}

function evaluarAccion(a: AccionDisparadorValidada, h: HechosSimulacion, etapas: EtapasSimulacion, nombres: NombresSimulacion): PasoSimulacionVista {
  const nueva = evaluarAccionNueva(a, h, nombres);
  if (nueva) return nueva;
  const frase = fraseAccion({ tipo: a.tipo, etiqueta: a.etiqueta, url: a.url }, a.etapaId ? etapas.get(a.etapaId)?.nombre : null);
  if (a.tipo === 'mover_etapa') {
    const destino = a.etapaId ? etapas.get(a.etapaId) : undefined;
    if (!destino) return { estado: 'no', texto: 'La etapa de destino ya no existe.' };
    if (destino.tipoPersona !== h.tipo) {
      return { estado: 'no', texto: `No la movería: «${destino.nombre}» es de un pipeline de ${destino.tipoPersona === 'lead' ? 'leads' : 'clientes'}.` };
    }
    if (h.posicion?.etapaId === a.etapaId) return { estado: 'no', texto: `Ya está en «${destino.nombre}».` };
    return { estado: 'si', texto: `La pasaría a «${destino.nombre}».` };
  }
  if (a.tipo === 'webhook') return { estado: 'si', texto: `${frase[0]!.toUpperCase()}${frase.slice(1)}.` };
  if (a.tipo === 'plantilla') {
    return { estado: 'si', texto: 'Quedaría para recibir el WhatsApp de la campaña: sale solo si autorizó mensajes, en el horario de envío y una sola vez.' };
  }
  if (!h.conversacion) return { estado: 'no', texto: `No ${frase}: no tiene conversación en Chatwoot.` };
  if (a.tipo === 'nota') return { estado: 'si', texto: `Dejaría una nota interna en su conversación: «${a.nota}».` };
  if (a.tipo === 'etiqueta' && h.conversacion.etiquetas.includes(a.etiqueta!)) return { estado: 'info', texto: `Ya tiene la etiqueta «${a.etiqueta}».` };
  return { estado: 'si', texto: `${frase[0]!.toUpperCase()}${frase.slice(1)} en su conversación.` };
}

const SIN_NOMBRES: NombresSimulacion = { personas: new Map(), equipos: new Map() };

/** Lo que haría la regla con la persona hoy. */
export function simularRegla(
  d: DisparadorValidado,
  h: HechosSimulacion,
  etapas: EtapasSimulacion,
  ahora: number,
  nombres: NombresSimulacion = SIN_NOMBRES,
): { pasos: PasoSimulacionVista[]; resumen: string } {
  const programada = esProgramada(d.condicion);
  const nombre = h.nombre || 'esta persona';
  const pasos: PasoSimulacionVista[] = [];
  const cuando = evaluarCuando(d, h, etapas, ahora);
  pasos.push({ estado: cuando.estado, texto: `Cuándo: ${cuando.texto}` });

  const hechos: HechosCondicion = {
    etapaId: h.posicion?.etapaId ?? null,
    etiquetas: h.conversacion?.etiquetas ?? [],
    temperatura: h.lead?.nivel ?? null,
  };
  const cumplidas = d.condiciones.map(c => {
    const si = cumpleCondicionExtra(c, hechos);
    const frase = fraseCondicionExtra(c, c.etapaId ? etapas.get(c.etapaId)?.nombre : null, programada);
    pasos.push({ estado: si ? 'si' : 'no', texto: `${programada ? 'A quien' : 'Y además'} ${frase}: ${si ? 'sí' : 'no'}.` });
    return si;
  });
  const seCumplen = d.condiciones.length === 0 || (d.combinar === 'o' ? cumplidas.some(Boolean) : cumplidas.every(Boolean));
  const lista = seCumplen ? d.acciones : d.accionesSiNo;
  const acciones = lista.map(a => evaluarAccion(a, h, etapas, nombres));
  if (!seCumplen && lista.length === 0) {
    pasos.push({ estado: 'no', texto: programada ? 'No cumple las condiciones de «a quién»: la regla no la tocaría.' : 'No se cumplen las condiciones: no haría nada.' });
  }
  else pasos.push(...acciones.map(a => ({ ...a, texto: `${seCumplen ? 'Entonces' : 'Si no se cumple'}: ${a.texto}` })));

  const hace = lista.filter((_, i) => acciones[i]!.estado === 'si').map(a => fraseDe(a, etapas, nombres));
  let resumen: string;
  if (cuando.estado === 'no') resumen = `Hoy, con ${nombre}, la regla no haría nada.`;
  else if (programada && !seCumplen) resumen = `${nombre} no cumple las condiciones: la regla no la tocaría.`;
  else if (programada && hace.length === 0) resumen = `Con ${nombre}, la regla no tendría nada que hacer.`;
  else if (programada) resumen = `La próxima vez que llegue la hora, si sigue cumpliendo las condiciones y entra en el tope, con ${nombre} la regla ${unirFrase(hace, 'y')}.`;
  else if (hace.length === 0) resumen = `Con ${nombre}, la regla no tendría nada que hacer.`;
  else if (cuando.estado === 'espera') resumen = `Todavía no. Cuando se cumpla el plazo, con ${nombre} la regla ${unirFrase(hace, 'y')}.`;
  else if (cuando.estado === 'info') resumen = `Si ${nombre} escribiera eso, la regla ${unirFrase(hace, 'y')}.`;
  else resumen = `Con ${nombre}, la regla ${unirFrase(hace, 'y')}.`;
  pasos.push({
    estado: 'info',
    texto: programada
      ? 'Al guardarla, actúa desde la próxima vez que llegue la hora, una sola vez por persona en cada vez.'
      : 'Al guardarla, la regla cuenta desde ese momento: lo que ya pasó no la dispara.',
  });
  return { pasos, resumen };
}
