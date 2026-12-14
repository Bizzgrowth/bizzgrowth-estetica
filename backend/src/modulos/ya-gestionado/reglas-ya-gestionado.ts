import {
  INTERRUPTOR_EXCLUSION_YA_GESTIONADO,
  JUSTIFICACION_YA_GESTIONADO,
  type CampoExportacionYaGestionado,
  type EstadoInterruptorYaGestionado,
} from '../../comun/contratos';
import { interruptor } from '../../integraciones/chatwoot';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { normalizarCorreo, normalizarTelefonoMeta, sha256Hex } from '../meta-capi/reglas-meta-capi';

/**
 * E-P3X ·: las reglas puras de la lista de exclusión «ya
 * gestionado». Leer el interruptor, validar una justificación, decidir qué
 * se marca solo y armar el archivo con hashes es código, no un modelo.
 *
 * **El evento del marcado automático.** `leads.primera_respuesta_en`: es el
 * único dato que el CRM guarda cuando una persona del equipo atiende a un
 * contacto, y lo escriben tres caminos, los tres humanos:
 *
 * 1. la respuesta de una persona en Chatwoot, que el agente lleva al CRM con
 * la hora real del mensaje (`interno/casos-agente-interno.ts`,
 *    `registrarPrimeraRespuesta`, auditoría `lead_primera_respuesta`);
 * 2. el clic «respondido» del pipeline (`scoring/casos-scoring.ts`,
 *    `marcarPrimeraRespuesta`);
 * 3. una llamada registrada con resultado «contestó» o «agendó» (
 *    `crm/casos-crm.ts`, `registrarInteraccion`).
 *
 * Los tres escriben con `WHERE primera_respuesta_en IS NULL`: la fecha se
 * escribe una vez y no cambia, así que es la llave de idempotencia del
 * marcado (índice único `exclusion_ya_gestionado_evento_automatico`, 046). Lo
 * que responde la IA sola no la escribe: no cuenta como «gestionado por un
 * humano» (Gherkin).
 *
 * Por qué un barrido y no un gancho en esos tres sitios: la primera respuesta
 * se escribe una sola vez, así que los leads atendidos antes de encender el
 * interruptor no volverían a pasar por ningún gancho y nunca entrarían en la
 * lista. El barrido (`SQL_MARCAR_AUTOMATICOS`) los alcanza y alcanza también
 * a un cuarto camino que se añada mañana.
 *
 * **Solo la persona marcada.** La marca no se hereda entre un lead y el
 * cliente en que se convirtió ni entre personas con el mismo teléfono: casi
 * todo cliente fue antes un lead atendido por una persona, y heredarla
 * apagaría el remarketing de clientes de P5. El lead convertido ya queda
 * fuera por «ya es cliente». Ver la decisión propuesta del frente.
 */

/** Cada cuánto corre el marcado automático en el worker (cron, hora del negocio). */
export const CRON_YA_GESTIONADO = '*/5 * * * *';
export const TRABAJO_YA_GESTIONADO = 'exclusion:ya-gestionado';
/** Inclusiones automáticas por vuelta y cuenta, como mucho: el resto entra en la vuelta siguiente. */
export const TOPE_POR_VUELTA = 2000;
/** Ids de leads que se copian en la auditoría de una vuelta, como mucho. */
export const IDS_EN_AUDITORIA = 200;

/** `encendido`, `apagado` o `desconocido` (cualquier otro valor cuenta como apagado). */
export function estadoInterruptorYaGestionado(entorno: NodeJS.ProcessEnv = process.env): EstadoInterruptorYaGestionado {
  return interruptor(INTERRUPTOR_EXCLUSION_YA_GESTIONADO, entorno);
}

/** Solo `encendido` marca solo y cambia las audiencias de P5. */
export function exclusionYaGestionadoEncendida(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return estadoInterruptorYaGestionado(entorno) === 'encendido';
}

/** Justificación de una marca a mano o de una reversión: de 5 a 300 caracteres, sin espacios a los lados. */
export function leerJustificacion(cuerpo: unknown, que: 'marcar' | 'revertir'): string {
  const valor = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>).justificacion : undefined;
  const texto = typeof valor === 'string' ? valor.trim() : '';
  const { minimo, maximo } = JUSTIFICACION_YA_GESTIONADO;
  if (texto.length < minimo || texto.length > maximo) {
    const ejemplo =
      que === 'marcar' ? '«la atendí por teléfono y ya agendó»': '«se marcó por error: nadie del equipo le ha escrito»';
    throw new ErrorValidacion(que === 'marcar' ? 'Di por qué la marcas como ya gestionada.' : 'Di por qué sale de la lista.', [
      { campo: 'justificacion', mensaje: `Entre ${minimo} y ${maximo} caracteres: p. ej. ${ejemplo}.` },
    ]);
  }
  return texto;
}

/**
 * Inclusión automática (idempotente): los leads con primera respuesta de una
 * persona que no tienen ya una inclusión vigente, cuyo evento no se incluyó
 * ya (aunque luego se revirtiera) y que nadie sacó de la lista después de ese
 * evento. Sin los de demostración (su teléfono no existe). `$1` cuenta, `$2`
 * tope. `ON CONFLICT DO NOTHING`: dos vueltas a la vez no duplican nada.
 */
export const SQL_MARCAR_AUTOMATICOS = `
  INSERT INTO exclusion_ya_gestionado (id, cuenta_id, lead_id, origen, evento, evento_en, estado)
  SELECT gen_random_uuid(), l.cuenta_id, l.id, 'automatico', 'primera_respuesta', l.primera_respuesta_en, 'vigente'
    FROM leads l
   WHERE l.cuenta_id = $1
     AND l.primera_respuesta_en IS NOT NULL
     AND NOT l.es_demo
     AND NOT EXISTS (
       SELECT 1 FROM exclusion_ya_gestionado m
        WHERE m.cuenta_id = l.cuenta_id AND m.lead_id = l.id
          AND (
            m.estado = 'vigente'
            OR (m.origen = 'automatico' AND m.evento_en = l.primera_respuesta_en)
            OR m.revertida_en >= l.primera_respuesta_en
          )
     )
   ORDER BY l.primera_respuesta_en, l.id
   LIMIT $2
  ON CONFLICT DO NOTHING
  RETURNING lead_id`;

//****  Exportación (hash, nunca el dato en claro)  ****//

/**
 * Columnas del archivo. Solo hashes: es el archivo que se lleva a la
 * plataforma de anuncios («hash del identificador, nunca el dato en claro»,
 * notas de). Sin ids internos ni nombres (minimización).
 *
 * Normalización: la de la API de conversiones de Meta («Customer Information
 * Parameters»; [D1] de `reglas-meta-capi.ts`):
 * - `ph`: «Remove symbols, letters, and any leading zeros. Phone numbers must
 *   include a country code»: el teléfono en E.164 de `normalizarTelefono`
 *   (regla del CRM), sin el «+».
 * - `em`: «Trim any leading and trailing spaces. Convert all characters to
 *   lowercase.»
 * - los dos «Hashing required.» (SHA-256, hex en minúsculas).
 * Que Custom Audiences (la lista de exclusión de anuncios) pida la
 * misma normalización y estas cabeceras es [VERIFICAR]: su página no está
 * descargada (URL en las dudas del frente).
 */
export const ESQUEMA_EXPORTACION: readonly CampoExportacionYaGestionado[] = [
  {
    campo: 'telefono_sha256',
    descripcion:
      'SHA-256 (hex, minúsculas) del teléfono en E.164 sin el «+» (solo dígitos con el código de país), normalización [D1] de Meta. Vacío si no se puede normalizar. Nunca el teléfono en claro.',
  },
  {
    campo: 'correo_sha256',
    descripcion: 'SHA-256 (hex, minúsculas) del correo en minúsculas y sin espacios a los lados [D1]. Solo clientes; vacío si no hay. Nunca el correo en claro.',
  },
];

export interface ContactoExportable {
  /** Teléfono en claro, ya descifrado (null si no hay o no se pudo leer). */
  telefono: string | null;
  /** Correo en claro, ya descifrado (null si no hay). */
  correo: string | null;
}

export interface FilasExportacion {
  filas: [string | null, string | null][];
  /** Contactos sin teléfono ni correo normalizables: no salen. */
  sinIdentificador: number;
  /** Filas idénticas a otra (mismo teléfono y mismo correo): salen una vez. */
  repetidas: number;
}

/** Hashes de cada contacto, sin repetir filas idénticas, en el orden de entrada. */
export function filasExportacion(contactos: readonly ContactoExportable[]): FilasExportacion {
  const vistas = new Set<string>();
  const filas: [string | null, string | null][] = [];
  let sinIdentificador = 0;
  let repetidas = 0;
  for (const contacto of contactos) {
    const telefono = normalizarTelefonoMeta(contacto.telefono);
    const correo = normalizarCorreo(contacto.correo);
    if (!telefono && !correo) {
      sinIdentificador += 1;
      continue;
    }
    const fila: [string | null, string | null] = [telefono ? sha256Hex(telefono) : null, correo ? sha256Hex(correo) : null];
    const llave = `${fila[0] ?? ''}|${fila[1] ?? ''}`;
    if (vistas.has(llave)) {
      repetidas += 1;
      continue;
    }
    vistas.add(llave);
    filas.push(fila);
  }
  return { filas, sinIdentificador, repetidas };
}

/**
 * CSV del archivo: cabecera y una fila por contacto, separadas por CRLF, sin
 * BOM y sin comillas. Todo lo que lleva es ASCII (nombres de columna y hex),
 * así que no hace falta escapar nada ni marcar la codificación; un BOM, en
 * cambio, se pegaría al nombre de la primera columna en un cargador que no lo
 * espere.
 */
export function csvExportacion(filas: readonly (readonly [string | null, string | null])[]): string {
  const lineas = [ESQUEMA_EXPORTACION.map(c => c.campo).join(','), ...filas.map(([telefono, correo]) => `${telefono ?? ''},${correo ?? ''}`)];
  return `${lineas.join('\r\n')}\r\n`;
}

/** SHA-256 del archivo (de sus bytes en UTF-8), en hex minúsculas. */
export function sha256DelArchivo(contenido: string): string {
  return sha256Hex(contenido);
}

/** `exclusion-ya-gestionado-T15-04-05Z.csv`. */
export function nombreArchivo(generadoEn: Date): string {
  return `exclusion-ya-gestionado-${generadoEn.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')}.csv`;
}
