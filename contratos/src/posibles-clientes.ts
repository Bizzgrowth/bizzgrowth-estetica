import { ZONA_HORARIA } from './zona';
/**
 * (lista única fila 63): «Posibles clientes» desde las conversaciones de Chatwoot.
 *
 * Un análisis de las conversaciones encontró en Chatwoot 19
 * clientes seguros y 10 probables: personas que ya se atendieron, con cita o con un servicio, que hoy siguen como
 * leads. El CRM lo vuelve repetible: mientras lee Chatwoot, busca unas pocas señales escritas (las de mejor precisión
 * del análisis) y propone a esa persona en «Clientes › Posibles clientes» con el **motivo** y la fecha, nunca con el
 * mensaje ni con lo que se hizo. **Nadie pasa a cliente solo:** una persona de Gestión o la asesora pulsa «Pasar a
 * cliente» (la misma lógica, `CasosCrm.pasarAClienteDe`) o «Descartar».
 *
 * Contrato entre el backend (`backend/src/modulos/posibles-clientes/`) y el panel (Clientes).
 */

/**
 * Las señales, de la más fuerte a la más débil. Cada una dice de dónde sale:
 *  - `asesora_confirmo_cita`: una asesora le escribió que su cita quedó confirmada o agendada.
 *  - `nota_cliente_antigua`: una nota privada de una asesora dice que ya es cliente («CLIENTE ANTIGUA»).
 *  - `dice_atendida_en_el_negocio`: la persona cuenta que ya se atendió aquí («me lo hice con ustedes», «soy cliente
 *    de la doctora»). Sin «aquí» o «con ustedes» no cuenta: muchas se lo hicieron en otro negocio.
 *  - `dice_historia_o_abono`: habla de su ficha del cliente o de un abono que hizo.
 *  - `dice_asesoria_previa`: cuenta que ya fue a asesoría.
 *  - `dice_control`: habla de su control o de su cita de control.
 * Las que el análisis midió con poca precisión («tengo cita», «soy cliente» del botón del anuncio, la etiqueta
 * `consulta-negocio`, «me hice» sin decir dónde) no se usan.
 */
export const SENALES_POSIBLE_CLIENTE = [
  'asesora_confirmo_cita',
  'nota_cliente_antigua',
  'dice_atendida_en_el_negocio',
  'dice_historia_o_abono',
  'dice_asesoria_previa',
  'dice_control',
] as const;
export type SenalPosibleCliente = (typeof SENALES_POSIBLE_CLIENTE)[number];

export const ESTADOS_POSIBLE_CLIENTE = ['propuesto', 'convertido', 'descartado'] as const;
export type EstadoPosibleCliente = (typeof ESTADOS_POSIBLE_CLIENTE)[number];

/** La fecha como la lee el negocio: «12 de noviembre de 2026» (Bogotá). */
export function fechaMotivo(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return 'una fecha sin registrar';
  return new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: ZONA_HORARIA }).format(fecha);
}

/**
 * El motivo en una frase, sin nada de salud: ni el mensaje, ni el servicio, ni la zona del cuerpo. Un hecho, un
 * sitio: la API y el panel dicen lo mismo.
 */
export function textoMotivoPosibleCliente(senal: SenalPosibleCliente, iso: string): string {
  const fecha = fechaMotivo(iso);
  switch (senal) {
    case 'asesora_confirmo_cita':
      return `La asesora confirmó su cita el ${fecha}.`;
    case 'nota_cliente_antigua':
      return `Una asesora anotó el ${fecha} que ya es cliente.`;
    case 'dice_atendida_en_el_negocio':
      return `Contó el ${fecha} que ya se atendió en el negocio.`;
    case 'dice_historia_o_abono':
      return `Habló el ${fecha} de su ficha del cliente o de un abono.`;
    case 'dice_asesoria_previa':
      return `Contó el ${fecha} que ya fue a asesoría.`;
    case 'dice_control':
      return `Habló el ${fecha} de su control en el negocio.`;
  }
}

/** Una señal encontrada: cuál, cuándo (la última vez) y en qué conversación de Chatwoot. */
export interface MotivoPosibleCliente {
  senal: SenalPosibleCliente;
  /** ISO: la última vez que apareció. */
  en: string;
  /** La conversación de Chatwoot (su número, el de la URL), para revisarla. */
  conversacion: number;
  /** `textoMotivoPosibleCliente(senal, en)`. */
  texto: string;
}

/** Una persona propuesta. */
export interface PosibleClienteVista {
  id: string;
  leadId: string;
  /** El nombre de su ficha (nombres y primer apellido) o, si no tiene, el nombre con que llegó. */
  nombre: string;
  /** Las señales, de la más fuerte a la más débil. */
  motivos: MotivoPosibleCliente[];
  estado: EstadoPosibleCliente;
  /** ISO: cuándo se propuso por primera vez. */
  detectadoEn: string;
  /** ISO, quién y qué: solo si ya se resolvió. */
  resueltoEn: string | null;
  resueltoPor: string | null;
  clienteId: string | null;
}

/** `GET /api/posibles-clientes`. */
export interface ListaPosiblesClientes {
  items: PosibleClienteVista[];
  /** Cuántos esperan revisión (con el filtro de quien pregunta). */
  porRevisar: number;
  /** Si el CRM busca señales al leer Chatwoot (interruptor `posibles_clientes`). Apagado, la lista no crece. */
  busquedaEncendida: boolean;
  /** La cuenta de Chatwoot, para armar el enlace a la conversación (`null` si no se sabe). */
  cuentaChatwoot: string | null;
}

/** El resultado de «Descartar». */
export interface ResultadoDescartePosibleCliente {
  id: string;
  estado: 'descartado';
}

/** El (?) de la lista, en palabras del negocio. Un hecho, un sitio. */
export const AYUDA_POSIBLES_CLIENTES =
  'Personas que por lo escrito en Chatwoot parecen clientes del negocio: la asesora confirmó su cita, anotó que ya es cliente, o la persona contó que ya se atendió aquí. Nadie pasa a cliente solo: revisa la conversación y pulsa «Pasar a cliente» o «Descartar». No se muestra lo que escribió.';
