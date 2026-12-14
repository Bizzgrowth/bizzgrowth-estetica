import type { EtapaEmbudo, QuienResponde } from '@bizzgrowth-crm/contratos';

/** Rótulos de las etapas del embudo, en orden. */
export const ETIQUETA_ETAPA: Record<EtapaEmbudo, string> = {
  saludo: 'Saludo',
  informacion: 'Información',
  agendar: 'Agendar',
  pago: 'Pago',
  cita: 'Cita',
};

export const ETIQUETA_RESPONDE: Record<QuienResponde, string> = {
  agente: 'La IA',
  asesora: 'Asesora',
  ambos: 'La IA y una asesora',
  nadie: 'Sin respuesta',
};

/** Estados de una conversación en Chatwoot. */
export const ETIQUETA_ESTADO_CONVERSACION: Record<string, string> = {
  open: 'Abierta',
  pending: 'Con la IA',
  resolved: 'Resuelta',
  snoozed: 'En espera',
};

/** Palabras del identificador del cerebro que llevan tilde o mayúscula. */
const PALABRAS: Record<string, string> = {
  consultoria: 'consultoría',
  estrategica: 'estratégica',
  asesoria: 'asesoría',
  diseno: 'diseño',
  optimizacion: 'optimización',
  capacitacion: 'capacitación',
  gestion: 'gestión',
  analisis: 'análisis',
};

/** `consultoria-estrategica` → «Consultoría estratégica». `null` → «Sin servicio». */
export function nombreTratamiento(id: string | null | undefined): string {
  if (!id) return 'Sin servicio';
  const texto = id
    .split('-')
    .map(p => PALABRAS[p] ?? p)
    .join(' ');
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** 42 → «42 s»; 300 → «5 min»; 7380 → «2 h 3 min». */
export function duracion(segundos: number | null | undefined): string {
  if (segundos === null || segundos === undefined) return '—';
  if (segundos < 60) return `${segundos} s`;
  const minutos = Math.round(segundos / 60);
  if (minutos < 60) return `${minutos} min`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  if (horas < 48) return resto ? `${horas} h ${resto} min` : `${horas} h`;
  return `${Math.round(horas / 24)} días`;
}

/** «hace un momento», «hace 3 min», «hace 2 h», «hace 1 día», «hace 4 días». */
export function haceCuanto(iso: string | null | undefined, ahora: number = Date.now()): string {
  if (!iso) return '—';
  const segundos = Math.max(0, Math.round((ahora - Date.parse(iso)) / 1000));
  if (segundos < 60) return 'hace un momento';
  const minutos = Math.floor(segundos / 60);
  if (minutos < 60) return `hace ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `hace ${horas} h`;
  const dias = Math.floor(horas / 24);
  return dias === 1 ? 'hace 1 día' : `hace ${dias} días`;
}
