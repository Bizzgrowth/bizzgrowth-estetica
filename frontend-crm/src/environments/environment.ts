// Desarrollo local. El backend del CRM se levanta con ops/compose (ver docs/06-operacion/entorno-local.md).
export const environment = {
  production: false,
  apiUrl: 'http://127.0.0.1:4000/api/',
  nombreAplicacion: 'Bizzgrowth CRM',
  // Minutos sin actividad antes de cerrar la sesión (aprobado: 15). El aviso
  // «¿Sigues ahí?» sale un minuto antes; ver `inactivity.service.ts`.
  minutosInactividad: 1440,
  // Chatwoot local (repo chatwoot), en el 3000.
  chatwootUrl: 'http://localhost:3000' as string | null,
};
