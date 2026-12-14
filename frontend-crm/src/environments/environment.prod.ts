// Producción. La URL real se fija al desplegar; no hay secretos en este archivo.
export const environment = {
  production: true,
  apiUrl: '/api/',
  nombreAplicacion: 'Bizzgrowth CRM',
  // Minutos sin actividad antes de cerrar la sesión (aprobado: 15). El aviso
  // «¿Sigues ahí?» sale un minuto antes; ver `inactivity.service.ts`.
  minutosInactividad: 1440,
  // Bandeja de Chatwoot. `null` = se deduce del dominio del panel cambiando
  // `crm.` por `chat.`, que es la convención del despliegue (06-despliegue ).
  chatwootUrl: null as string | null,
};
