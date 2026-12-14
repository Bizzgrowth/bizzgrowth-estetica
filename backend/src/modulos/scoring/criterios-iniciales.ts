import { randomUUID } from 'crypto';
import type { BaseDatos } from '../../nucleo/base-datos';

/**
 * Criterios de scoring con los que arranca cualquier cuenta.
 *
 * Viven aquí y no en el SQL porque el esquema corre
 * **antes** que la semilla: un `INSERT ... SELECT FROM cuentas` dentro del SQL
 * no ve ninguna cuenta en una instalación nueva, y el negocio arrancaba sin
 * criterios y con todos los leads empatados en «tibio».
 *
 * Son un punto de partida, no una política fija: el negocio los ajusta desde
 * el panel sin que nadie despliegue nada.
 */
export const CRITERIOS_INICIALES = [
  {
    codigo: 'servicio',
    nombre: 'Servicio de interés',
    descripcion:
      'Cuánto pesa el servicio por el que pregunta. Los de mayor ticket priorizan la atención, sin que eso cambie el trato.',
    tipo: 'servicio_interes',
    peso: 30,
  },
  {
    codigo: 'ticket',
    // (122): ya no mira los precios internos, sino la marca «Servicio de alto valor» de Servicios.
    nombre: 'Servicio de alto valor',
    descripcion:
      'Suma si el servicio que le interesa está marcado «Servicio de alto valor» en Servicios. No usa precios y nunca se le muestra al cliente.',
    tipo: 'ticket_potencial',
    peso: 25,
  },
  {
    codigo: 'intencion',
    nombre: 'Señales de intención',
    descripcion: 'Pide cita, pregunta por disponibilidad o por el costo de la asesoría.',
    tipo: 'intencion',
    peso: 20,
  },
  {
    codigo: 'urgencia',
    nombre: 'Urgencia comercial',
    descripcion:
      'Menciona una fecha, un viaje o un evento próximo. No incluye urgencias negocios, que escalan y no puntúan.',
    tipo: 'urgencia_comercial',
    peso: 15,
  },
  {
    codigo: 'recencia',
    nombre: 'Qué tan reciente es',
    descripcion: 'Un lead de hoy se atiende antes que uno de la semana pasada.',
    tipo: 'recencia',
    peso: 10,
  },
  // Señales de las conversaciones reales de WhatsApp: hoy
  // el recálculo deja leads «fríos» y la Asignación los deja «sin dueño»
  // porque el score y el routing no leían nada de Chatwoot. Los pesos son
  // ESTIMACIÓN (no hay casos reales con los que calibrarlos todavía): se
  // proponen más bajos que los criterios de texto porque confirman una
  // interacción real y no solo una palabra en el primer mensaje, y la
  // negocio los puede subir o apagar desde el panel sin desplegar nada.
  {
    codigo: 'respuesta_whatsapp',
    nombre: 'Respondió por WhatsApp',
    descripcion:
      'ESTIMACIÓN. Si el cliente respondió en la conversación de WhatsApp y cuántas veces (del sincronizador de Chatwoot). Sube con cada respuesta, hasta 4.',
    tipo: 'respuesta_whatsapp',
    peso: 10,
  },
  {
    codigo: 'etapa_embudo',
    nombre: 'Etapa del embudo en WhatsApp',
    descripcion:
      'ESTIMACIÓN. La etapa más avanzada de sus conversaciones: saludo, información, agendar, pago o cita (clasificador del cerebro + etiquetas del agente).',
    tipo: 'etapa_embudo',
    peso: 15,
  },
  {
    codigo: 'recencia_actividad_whatsapp',
    nombre: 'Actividad reciente en WhatsApp',
    descripcion:
      'ESTIMACIÓN. Horas desde el último mensaje de la conversación, aunque el lead sea antiguo: una conversación reactivada hoy sube.',
    tipo: 'recencia_actividad_whatsapp',
    peso: 10,
  },
  {
    codigo: 'intencion_agendar_o_precio',
    nombre: 'Pidió agendar o precio por WhatsApp',
    descripcion:
      'ESTIMACIÓN. Intenciones de querer agendar, disponibilidad o precio detectadas por el clasificador en la conversación.',
    tipo: 'intencion_agendar_o_precio',
    peso: 10,
  },
  {
    codigo: 'tomada_por_asesora',
    nombre: 'Una asesora ya la atiende',
    descripcion:
      'ESTIMACIÓN. Una persona del equipo (no el agente de IA) ya respondió la conversación: alguien ya invirtió tiempo en ella.',
    tipo: 'tomada_por_asesora',
    peso: 5,
  },
] as const;

/**
 * Deja la cuenta con scoring utilizable. Es idempotente: si ya tiene criterios
 * los respeta, de modo que llamarlo dos veces no pisa lo que configuró la
 * negocio.
 */
export async function sembrarScoring(db: BaseDatos, cuentaId: string): Promise<void> {
  for (const criterio of CRITERIOS_INICIALES) {
    await db.query(
      `INSERT INTO criterios_scoring (id, cuenta_id, codigo, nombre, descripcion, tipo, peso)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (cuenta_id, codigo) DO NOTHING`,
      [
        randomUUID(),
        cuentaId,
        criterio.codigo,
        criterio.nombre,
        criterio.descripcion,
        criterio.tipo,
        criterio.peso,
      ],
    );
  }
  await db.query(
    `INSERT INTO umbrales_scoring (cuenta_id) VALUES ($1) ON CONFLICT (cuenta_id) DO NOTHING`,
    [cuentaId],
  );
}
