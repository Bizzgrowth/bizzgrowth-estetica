/**
 * Las ÚNICAS «clientes» del simulador. Conjunto fijo y pequeño a propósito:
 * el agente crea un lead (y auditoría inmutable) en el CRM por cada teléfono
 * nuevo que le escribe; con siempre los mismos cinco, las pruebas reutilizan
 * los mismos cinco leads en vez de crear uno nuevo cada vez (README ).
 *
 * El nombre lleva «(SIMULADOR)»: Chatwoot lo toma de `profile.name` al crear
 * el contacto, y así se reconoce en Chatwoot y en el CRM.
 *
 * Numeración: NDC 390, que según el SIGRI de la CRC
 * (plan de numeración del país del ejemplo)
 * tiene sus 10.000 bloques RESERVADOS, sin empresa y ninguno asignado; la Res.
 * CRC 5050/2016 art. 6.2.1.2.2 atribuye 300–399 a móviles, así que estos
 * números pasan los validadores de teléfono colombiano sin poder ser de nadie.
 * Bloque 390 999 01xx: no se mezcla con la demo del CRM (390 000 0001…1028)
 * ni con el número de la bandeja (390 999 0001). Hasta se usó
 * 300 999 01xx, que está asignado a un operador.
 */
export interface ClienteFija {
  /** Solo dígitos (wa_id). */
  telefono: string;
  nombre: string;
}

export const CLIENTES: readonly ClienteFija[] = [
  { telefono: '573909990101', nombre: 'Ana María Quintero' },
  { telefono: '573909990102', nombre: 'Carla Jiménez Duarte' },
  { telefono: '573909990103', nombre: 'Daniela Ospina Vélez' },
  { telefono: '573909990104', nombre: 'Marta Lucía Cifuentes' },
  { telefono: '573909990105', nombre: 'Juliana Restrepo Mejía' },
  { telefono: '573909990106', nombre: 'Valentina Arango Ruiz' },
  // La que usa ops/simulador/crear-bandeja.sh.
  { telefono: '573909990199', nombre: 'Verificador (SIMULADOR)' },
];

export function esClienteDelSimulador(telefono: string): boolean {
  return CLIENTES.some((p) => p.telefono === telefono);
}
