/**
 * TRAZABILIDAD: la marca del dispositivo. Un identificador ALEATORIO que este navegador guarda
 * la primera vez y manda en cada petición al CRM (`X-Dispositivo`), para distinguir equipos en el historial de
 * accesos. No es una huella: no se calcula del equipo, no se comparte con nadie y se pierde al borrar los datos del
 * sitio (entonces se crea otra). Sobrevive a cerrar la sesión a propósito: así se ve que es el mismo equipo.
 */
const CLAVE_DISPOSITIVO = 'crm.dispositivo';

let enMemoria: string | null = null;

function nueva(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from({ length: 4 }, () => Math.random().toString(16).slice(2, 10).padEnd(8, '0')).join('-');
}

/** La marca de este navegador; la crea si no hay. Sin almacenamiento (modo privado estricto), una por pestaña. */
export function marcaDispositivo(): string {
  try {
    const guardada = localStorage.getItem(CLAVE_DISPOSITIVO);
    if (guardada && /^[A-Za-z0-9-]{8,64}$/.test(guardada)) return guardada;
    const creada = nueva();
    localStorage.setItem(CLAVE_DISPOSITIVO, creada);
    return creada;
  } catch {
    enMemoria ??= nueva();
    return enMemoria;
  }
}
