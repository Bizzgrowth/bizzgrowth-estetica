import {
  esProgramada,
  fraseAccion,
  fraseCondicionExtra,
  fraseCuando,
  fraseDisparador,
  type AccionDisparadorEntrada,
  type AccionDisparadorVista,
  type DisparadorVista,
  type EntradaDisparador,
  type ReglaEtiquetaVista,
} from '@bizzgrowth-crm/contratos';

/** Una acción guardada, en palabras («mueve a «Seguimiento»», «pone la etiqueta «vip»», «crea la tarea…»). */
function fraseDeAccion(a: AccionDisparadorVista): string {
  return fraseAccion(
    {
      tipo: a.tipo,
      etiqueta: a.etiqueta,
      equipoNombre: a.equipoNombre,
      url: a.url,
      campanaNombre: a.campanaNombre ?? null,
      usuarioNombre: a.usuarioNombre ?? null,
      equipoCrmNombre: a.equipoCrmNombre ?? null,
      titulo: a.titulo ?? null,
      dias: a.dias ?? null,
      responsable: a.responsable ?? null,
      campo: a.campo ?? null,
      valor: a.valor ?? null,
    },
    a.etapaNombre,
  );
}

/** La regla entera en una frase: «Si lleva 3 días en Agendada, y además…, entonces… Si no se cumple, …». */
export function fraseDeRegla(d: DisparadorVista): string {
  const aQuien = esProgramada(d.condicion);
  return fraseDisparador({
    cuando: fraseCuando(d, d.etapaCondicionNombre),
    condiciones: d.condiciones.map(c => fraseCondicionExtra(c, c.etapaNombre, aQuien)),
    combinar: d.combinar,
    acciones: d.acciones.map(fraseDeAccion),
    siNo: d.accionesSiNo.map(fraseDeAccion),
    aQuien,
    tope: d.programada?.tope ?? null,
  });
}

/** Una acción guardada, como la pide la API para volver a guardarla (sin la clave del aviso: nunca vuelve). */
function entradaDeAccion(a: AccionDisparadorVista): AccionDisparadorEntrada {
  return {
    tipo: a.tipo,
    etapaId: a.etapaId,
    etiqueta: a.etiqueta,
    equipoId: a.equipoId,
    nota: a.nota,
    url: a.url,
    campos: a.campos,
    campanaId: a.campanaId ?? null,
    usuarioId: a.usuarioId ?? null,
    equipoCrmId: a.equipoCrmId ?? null,
    titulo: a.titulo ?? null,
    dias: a.dias ?? null,
    responsable: a.responsable ?? null,
    campo: a.campo ?? null,
    valor: a.valor ?? null,
  };
}

/** Una regla guardada, como la pide la API (para abrirla en el editor o pedir su vista previa). */
export function entradaDeRegla(r: DisparadorVista): EntradaDisparador {
  return {
    nombre: r.nombre,
    condicion: r.condicion,
    palabras: r.palabras,
    modoPalabras: r.modoPalabras,
    lineas: r.lineas,
    horas: r.horas,
    temperatura: r.temperatura,
    origen: r.origen,
    etapaCondicionId: r.etapaCondicionId,
    salvoEtiqueta: r.salvoEtiqueta,
    unaVez: r.unaVez,
    condiciones: r.condiciones,
    combinar: r.combinar,
    acciones: r.acciones.map(entradaDeAccion),
    accionesSiNo: r.accionesSiNo.map(entradaDeAccion),
    programada: r.programada,
  };
}

/** ¿Encenderla cambia algo de las personas o les escribe? Entonces se confirma antes. */
export function reglaPideConfirmar(r: Pick<EntradaDisparador, 'condicion' | 'acciones' | 'accionesSiNo'>): boolean {
  return esProgramada(r.condicion) || [...(r.acciones ?? []), ...(r.accionesSiNo ?? [])].some(a => a.tipo === 'asignar' || a.tipo === 'cambiar_dato' || a.tipo === 'plantilla');
}

/** Lo que pasa al encender una regla, en líneas cortas para la confirmación. `alcance`: «hoy tocaría a …». */
export function avisosAlEncender(r: Pick<EntradaDisparador, 'condicion' | 'acciones' | 'accionesSiNo'>, alcance: string | null): string[] {
  const todas = [...(r.acciones ?? []), ...(r.accionesSiNo ?? [])];
  const avisos: string[] = [];
  if (alcance) avisos.push(alcance);
  if (todas.some(a => a.tipo === 'asignar')) avisos.push('Cambia la asesora de los leads que cumplan la regla. Si su conversación ya la tiene alguien en Chatwoot, no se la quita.');
  if (todas.some(a => a.tipo === 'cambiar_dato')) avisos.push('Cambia datos de las personas que cumplan la regla. Cada cambio queda en la auditoría y no se deshace solo.');
  if (todas.some(a => a.tipo === 'plantilla')) {
    avisos.push('A cada persona que cumpla la regla le llega el mensaje automático elegido, solo si autorizó mensajes y en el horario de envío, una vez. Un mensaje enviado no se puede retirar.');
  }
  return avisos;
}

/** Una regla por etiqueta: «Cuando el equipo pone la etiqueta «abono-pagado» en Chatwoot, pasa a «Agendada»». */
export function fraseDeReglaEtiqueta(r: ReglaEtiquetaVista): string {
  const entonces = r.tipo === 'mover_etapa' ? `pasa a «${r.etapaNombre ?? 'otra etapa'}»` : 'avisa a otro sistema';
  return `Cuando el equipo pone la etiqueta «${r.etiqueta}» en Chatwoot, ${entonces}.`;
}

/** ¿La regla lleva a alguien a esta etapa (en «entonces» o en «si no»)? */
export function reglaLlevaA(d: DisparadorVista, etapaId: string): boolean {
  return [...d.acciones, ...d.accionesSiNo].some(a => a.tipo === 'mover_etapa' && a.etapaId === etapaId);
}

/** ¿La regla actúa sobre quien está en esta etapa (lleva un tiempo en ella o «y además está en» ella)? */
export function reglaMiraEtapa(d: DisparadorVista, etapaId: string): boolean {
  return d.etapaCondicionId === etapaId || d.condiciones.some(c => c.tipo === 'etapa' && c.etapaId === etapaId);
}
