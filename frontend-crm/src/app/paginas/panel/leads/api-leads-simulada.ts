import {
  ESTADOS_LEAD,
  filtrarLeads,
  hoyEnBogota,
  type ConsultaLeads,
  type EstadoLead,
  type LeadConConversacion,
  type PaginaLeads,
} from '@bizzgrowth-crm/contratos';

/**
 * para las pruebas del panel, lo que respondería `GET /api/conversaciones/leads?pagina=…` con estos leads: la
 * misma función que usa el servidor (`filtrarLeads` de los contratos), así las pruebas de la pantalla miran la página
 * que llegaría de verdad. Solo la usan los `*.spec.ts`.
 */
export function paginaLeadsSimulada(todos: readonly LeadConConversacion[], consulta: ConsultaLeads, configurado = true): PaginaLeads {
  const resultado = filtrarLeads(todos, consulta, { hoy: hoyEnBogota(), sincronizacionConfigurada: configurado });
  const porEstado = Object.fromEntries(ESTADOS_LEAD.map(e => [e, 0])) as Record<EstadoLead, number>;
  for (const lead of todos) porEstado[lead.estado] += 1;
  return {
    ...resultado,
    totales: { todos: todos.length, porEstado },
    sincronizacion: { configurado, disponible: configurado, ultimaSincronizacion: null, version: 1, conversaciones: 0, bandejas: [], error: null, cuentaChatwoot: null },
  };
}
