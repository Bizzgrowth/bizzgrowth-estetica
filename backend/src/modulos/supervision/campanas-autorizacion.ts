import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';

/**
 * Autorización comercial «solo con plantilla».
 *
 * **Por qué.** El equipo decidió que la autorización para recibir
 * novedades y promociones se pide con una plantilla propia, con los botones
 * «Sí, acepto» / «No, gracias» y la baja con BAJA, **separada del
 * consentimiento de datos**, y que «ninguna campaña sale a quien no la haya
 * aceptado». La razón legal que cita es la Ley 2300/2023 Art. 5 par. 2:
 * «Cuando se trate de promociones para alimentar bases de datos, el
 * consumidor deberá saberlo y aceptarlo de manera explícita».
 * Hasta hoy el CRM usaba como autorización el consentimiento de datos que pide
 * el agente (`consentimiento_datos_aceptado`): era un sustituto, no una
 * aceptación explícita de mensajes comerciales.
 *
 * **Cómo llega la respuesta.** Al tocar un botón de respuesta rápida de una
 * plantilla, Meta manda un mensaje `type: button` con `button.text` (el texto
 * del botón) y `context.id` (el wamid de la plantilla), según la documentación
 * de webhooks de la API de WhatsApp de Meta.
 * Chatwoot v4.17.1 lo guarda como mensaje entrante con `content` = texto del
 * botón y `content_attributes.in_reply_to` = id en Chatwoot del mensaje de
 * plantilla (ver `MensajeChatwootLeido`). El CRM ya lee esos mensajes
 * (`crm/sincronizador-chatwoot.ts`, `alMensajesEntrantes`, el mismo camino que
 * la baja por palabra clave de `campanas-baja.ts`): no hace falta webhook.
 *
 * **Qué cuenta como respuesta a la plantilla.** Solo un mensaje de la persona
 * cuyo texto es exactamente uno de los dos botones (sin tildes ni signos) y
 * cuyo `in_reply_to` es el `id_externo` de un envío **del CRM** de la plantilla
 * de autorización en esa misma conversación. Si Chatwoot no encontró el
 * mensaje citado en la conversación (p. ej. la conversación se cerró y la
 * respuesta abrió otra; la bandeja tiene `lock_to_single_conversation=false`)
 * y solo trae `context.id` (el wamid), el CRM no puede probar que lo citado
 * sea su plantilla (no guarda el wamid de su envío):
 * - «Sí, acepto» **no** cuenta: podría ser cualquier mensaje con «sí acepto»
 * escrito a mano (auditoría C-). Esa persona sigue sin
 *   autorización y se le puede volver a pedir.
 * - «No, gracias» **sí** cuenta (auditoría V-7): es la dirección prudente,
 *   porque deja de escribirle. Se atribuye al último envío del CRM de la
 *   plantilla de autorización a ese teléfono anterior a la respuesta (su
 *   texto exacto es la prueba de qué rechazó); sin ningún envío así, no
 *   cuenta.
 * Un «Sí, acepto» escrito a mano sin responder a la plantilla, o en respuesta
 * a otro mensaje, **no** cuenta. Una plantilla de autorización enviada a mano
 * desde Chatwoot (sin pasar por el CRM) tampoco: el CRM no tiene el texto que
 * se mostró y no puede probar qué se aceptó. Así se pide «solo con
 * plantilla»: la prueba es el envío del CRM con su texto exacto.
 *
 * **Qué se guarda** (`autorizaciones_comerciales`, migración 053): por hash
 * del teléfono, la decisión, la plantilla, el texto del botón, el SHA-256 del
 * texto exacto mostrado, el envío y dónde está el mensaje en Chatwoot. Y una
 * fila en `auditoria` por cada decisión nueva. **Vigente** = la última
 * decisión del teléfono es «aceptada».
 *
 * **Retiro.** Una baja por WhatsApp (`campanas-baja.ts`) deja aquí un retiro
 * con la misma fecha. Levantar la baja **no** devuelve la autorización: hace
 * falta un «Sí, acepto» nuevo a la plantilla (y que alguien levante la baja,
 * que sigue excluyendo por su lado).
 *
 * No responde nada al cliente: confirmar por el chat es otro frente.
 */

/** Canal de la autorización: el mismo de las campañas (`CANAL_CAMPANAS`, que no se importa para no cerrar un ciclo). */
export const CANAL_AUTORIZACION = 'whatsapp';

/**
 * Las plantillas de autorización y sus dos botones, tal como se crearon en la
 * WABA de una línea. Meta la aprobó y la reclasificó de UTILITY a MARKETING.
 * Una versión nueva de la plantilla se añade aquí, con su
 * prueba: no es configuración, porque cambia a quién se le puede escribir.
 */
export const PLANTILLAS_AUTORIZACION_COMERCIAL: Readonly<Record<string, { acepta: string; rechaza: string }>> = {
  autorizacion_novedades_v1: { acepta: 'Sí, acepto', rechaza: 'No, gracias' },
};

export const NOMBRES_PLANTILLAS_AUTORIZACION: readonly string[] = Object.keys(PLANTILLAS_AUTORIZACION_COMERCIAL);

export function esPlantillaDeAutorizacion(nombre: string | null | undefined): boolean {
  return Boolean(nombre) && Object.prototype.hasOwnProperty.call(PLANTILLAS_AUTORIZACION_COMERCIAL, nombre as string);
}

/**
 * Qué se exige de la autorización comercial a quien recibe una campaña:
 * `exigir`: toda campaña («ninguna campaña sale a quien no la haya
 *   aceptado»): solo sale a quien la tiene vigente.
 * - `pedir`: la propia plantilla de autorización: sale a quien no la tiene,
 *   pero no a quien ya respondió («Sí, acepto» o «No, gracias»).
 */
export type ModoAutorizacionComercial = 'exigir' | 'pedir';

export function modoAutorizacionDe(plantilla: string | null | undefined): ModoAutorizacionComercial {
  return esPlantillaDeAutorizacion(plantilla) ? 'pedir' : 'exigir';
}

export type DecisionComercial = 'aceptada' | 'rechazada' | 'retirada';

/** El motivo de exclusión que toca según el modo y la última decisión del teléfono, o `null`. */
export function motivoComercial(
  modo: ModoAutorizacionComercial,
  decision: DecisionComercial | null,
): 'sinAutorizacionComercial' | 'decisionComercial' | null {
  if (modo === 'exigir') return decision === 'aceptada' ? null : 'sinAutorizacionComercial';
  // `pedir`: a quien aceptó no se le vuelve a pedir; a quien dijo «No, gracias»,
  // tampoco [: ¿se vuelve a pedir a quien dijo «No, gracias»? Por
  // defecto no: la ley no deja obligar a aceptar]. Un retiro (BAJA) se rige por
  // la baja: activa, la excluye «Pidió no recibir mensajes»; levantada por una
  // persona, se puede volver a pedir.
  return decision === 'aceptada' || decision === 'rechazada' ? 'decisionComercial' : null;
}

/** Minúsculas, sin tildes, sin signos ni emojis, espacios simples. Mismo criterio que la baja. */
export function normalizarBoton(texto: string | null | undefined): string {
  return (texto ?? '')
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ¿Este texto es uno de los botones de esa plantilla? Exacto salvo tildes, mayúsculas y signos. */
export function decisionDeBoton(texto: string | null | undefined, plantilla: string | null | undefined): 'aceptada' | 'rechazada' | null {
  if (!esPlantillaDeAutorizacion(plantilla)) return null;
  const botones = PLANTILLAS_AUTORIZACION_COMERCIAL[plantilla as string]!;
  const normal = normalizarBoton(texto);
  if (!normal) return null;
  if (normal === normalizarBoton(botones.acepta)) return 'aceptada';
  if (normal === normalizarBoton(botones.rechaza)) return 'rechazada';
  return null;
}

/** ¿El texto es un botón de alguna plantilla de autorización? (filtro barato antes de ir a la base) */
function esAlgunBoton(texto: string): boolean {
  return NOMBRES_PLANTILLAS_AUTORIZACION.some(nombre => decisionDeBoton(texto, nombre) !== null);
}

//*************************************************//
//****  Lectura (exclusiones y envío)          ****//
//*************************************************//

type Consulta = Pick<BaseDatos, 'query'>;

/** La última decisión de cada teléfono (hash) de la lista. Los que no tienen ninguna no aparecen. */
export async function decisionesComerciales(db: Consulta, cuentaId: string, hashes: readonly string[]): Promise<Map<string, DecisionComercial>> {
  const unicos = [...new Set(hashes.filter(Boolean))];
  if (unicos.length === 0) return new Map();
  const filas = await db.query<{ telefono_hash: string; decision: DecisionComercial }>(
    `SELECT DISTINCT ON (telefono_hash) telefono_hash, decision
     FROM autorizaciones_comerciales
     WHERE cuenta_id = $1 AND canal = $2 AND telefono_hash = ANY($3::text[])
     ORDER BY telefono_hash, respondida_en DESC, registrada_en DESC, id DESC`,
    [cuentaId, CANAL_AUTORIZACION, unicos],
  );
  return new Map(filas.rows.map(f => [f.telefono_hash, f.decision]));
}

/** La última decisión de un teléfono (hash), o `null`. */
export async function decisionComercialDe(db: Consulta, cuentaId: string, telefonoHash: string | null): Promise<DecisionComercial | null> {
  if (!telefonoHash) return null;
  return (await decisionesComerciales(db, cuentaId, [telefonoHash])).get(telefonoHash) ?? null;
}

//*************************************************//
//****  Retiro por BAJA (lo llama la baja)     ****//
//*************************************************//

/**
 * Deja el retiro de la autorización que corresponde a una baja ya guardada en
 * `bajas_campanas` (038), con su misma fecha y su mismo mensaje. Idempotente
 * por mensaje: releer la conversación no lo duplica. Se registra aunque el
 * teléfono no hubiera aceptado nunca (la última decisión pasa a «retirada»).
 * Devuelve el id si es nuevo.
 */
export async function registrarRetiroPorBaja(
  db: Consulta,
  auditor: Auditor,
  cuentaId: string,
  conversacion: string,
  mensaje: string,
): Promise<string | null> {
  const id = randomUUID();
  const insertada = await db.query<{ id: string; baja_id: string; respondida_en: Date | string }>(
    `INSERT INTO autorizaciones_comerciales
       (id, cuenta_id, canal, telefono_hash, decision, origen, baja_id, conversacion_externa, mensaje_externo, respondida_en)
     SELECT $1::uuid, b.cuenta_id, b.canal, b.telefono_hash, 'retirada', 'baja_whatsapp', b.id, b.conversacion_externa, b.mensaje_externo, b.escrito_en
     FROM bajas_campanas b
     WHERE b.cuenta_id = $2 AND b.conversacion_externa = $3 AND b.mensaje_externo = $4
     ON CONFLICT (cuenta_id, conversacion_externa, mensaje_externo) DO NOTHING
     RETURNING id, baja_id, respondida_en`,
    [id, cuentaId, conversacion, mensaje],
  );
  const fila = insertada.rows[0];
  if (!fila) return null;
  await auditor.registrar({
    cuentaId,
    actorId: null,
    accion: 'autorizacion_comercial_retirada',
    recurso: 'autorizacion_comercial',
    recursoId: fila.id,
    solicitudId: randomUUID(),
    despues: {
      canal: CANAL_AUTORIZACION,
      origen: 'baja_whatsapp',
      baja: fila.baja_id,
      conversacion,
      mensaje,
      respondidaEn: new Date(fila.respondida_en).toISOString(),
    },
  });
  return fila.id;
}

//*************************************************//
//****  Registro de la respuesta al botón      ****//
//*************************************************//

interface EnvioDeAutorizacion {
  id: string;
  plantilla_nombre: string;
  contenido_cifrado: string | null;
}

@Injectable()
export class CasosAutorizacionComercial implements OnModuleInit {
  private readonly log = new Logger('AutorizacionComercial');
  /** Los registros van en fila, uno detrás de otro: el oyente del sincronizador no espera. */
  private cola: Promise<unknown> = Promise.resolve();
  private cuentaCache: { id: string | null; expira: number } | null = null;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: SincronizadorChatwoot | null,
  ) {}

  onModuleInit(): void {
    this.sincronizador?.alMensajesEntrantes(lectura => {
      this.cola = this.cola
        .then(() => this.registrar(lectura))
        .catch(error =>
          this.log.warn(`No se pudo registrar una respuesta a la autorización comercial: ${error instanceof Error ? error.message : String(error)}`),
        );
    });
  }

  /** Espera a que se registre lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.cola;
  }

  /**
   * Registra las respuestas con botón a la plantilla de autorización que haya
   * en los mensajes de una conversación. Solo WhatsApp (identidad = teléfono).
   * Idempotente por mensaje. Devuelve cuántas decisiones nuevas.
   */
  async registrar(lectura: MensajesEntrantes, cuentaIdDada?: string): Promise<number> {
    if (!lectura.porTelefono || !lectura.identidadHash) return 0;
    const candidatos = lectura.mensajes.filter(m => (m.respondeA !== null || m.respondeAExterno !== null) && esAlgunBoton(m.texto));
    if (candidatos.length === 0) return 0;
    const cuentaId = cuentaIdDada ?? (await this.cuentaDeChatwoot());
    if (!cuentaId) return 0;
    let nuevas = 0;
    for (const mensaje of candidatos) {
      const respondido = await this.envioRespondido(cuentaId, lectura, mensaje);
      if (!respondido) {
        // Sin el envío del CRM no hay prueba del texto que se aceptó: no cuenta (ver la cabecera).
        this.log.log(`Respuesta «${normalizarBoton(mensaje.texto)}» en la conversación ${lectura.conversacionId} sin envío de la plantilla de autorización del CRM: no se registra.`);
        continue;
      }
      const { envio, atribucion } = respondido;
      // Por otra conversación, `envioRespondido` solo devuelve envío para un «No, gracias» (V-7; C-1).
      const decision = decisionDeBoton(mensaje.texto, envio.plantilla_nombre);
      if (!decision || !envio.contenido_cifrado) continue;
      const textoSha256 = createHash('sha256').update(this.cifrador.descifrar(envio.contenido_cifrado), 'utf8').digest('hex');
      const id = randomUUID();
      const respondidaEn = new Date(mensaje.en);
      const insertada = await this.db.query<{ id: string }>(
        `INSERT INTO autorizaciones_comerciales
           (id, cuenta_id, canal, telefono_hash, decision, origen, plantilla_nombre, boton_texto, texto_sha256, envio_id,
            conversacion_externa, mensaje_externo, respondida_en)
         VALUES ($1, $2, $3, $4, $5, 'boton_plantilla', $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (cuenta_id, conversacion_externa, mensaje_externo) DO NOTHING
         RETURNING id`,
        [
          id,
          cuentaId,
          CANAL_AUTORIZACION,
          lectura.identidadHash,
          decision,
          envio.plantilla_nombre,
          mensaje.texto.trim().slice(0, 40),
          textoSha256,
          envio.id,
          String(lectura.conversacionId),
          String(mensaje.id),
          respondidaEn,
        ],
      );
      if (insertada.rows.length === 0) continue;
      nuevas += 1;
      const personas = await this.personasDe(cuentaId, lectura.identidadHash);
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: decision === 'aceptada' ? 'autorizacion_comercial_aceptada' : 'autorizacion_comercial_rechazada',
        recurso: 'autorizacion_comercial',
        recursoId: id,
        solicitudId: randomUUID(),
        despues: {
          canal: CANAL_AUTORIZACION,
          origen: 'boton_plantilla',
          plantilla: envio.plantilla_nombre,
          boton: mensaje.texto.trim().slice(0, 40),
          textoSha256,
          envio: envio.id,
          conversacion: String(lectura.conversacionId),
          mensaje: String(mensaje.id),
          respondidaEn: respondidaEn.toISOString(),
          // `in_reply_to` en la conversación del envío, o (solo «No, gracias») el último envío a ese teléfono (V-7).
          atribucion,
          clientes: personas.filter(p => p.tipo === 'cliente').map(p => p.id),
          leads: personas.filter(p => p.tipo === 'lead').map(p => p.id),
        },
      });
    }
    return nuevas;
  }

  /**
   * El envío del CRM de una plantilla de autorización al que responde el
   * mensaje (ver la cabecera) y cómo se atribuyó, o `null`.
   */
  private async envioRespondido(
    cuentaId: string,
    lectura: MensajesEntrantes,
    mensaje: MensajesEntrantes['mensajes'][number],
  ): Promise<{ envio: EnvioDeAutorizacion; atribucion: 'in_reply_to' | 'ultimo_envio_al_telefono' } | null> {
    if (mensaje.respondeA !== null) {
      // 1. Chatwoot sabe a qué mensaje de esta conversación responde: tiene que ser ese envío.
      const filas = await this.db.query<EnvioDeAutorizacion>(
        `SELECT e.id, e.plantilla_nombre, e.contenido_cifrado
         FROM envios_campana e
         WHERE e.cuenta_id = $1 AND e.estado = 'enviado' AND e.id_externo = $2 AND e.conversacion_externa = $3
           AND e.plantilla_nombre = ANY($4::text[])
         LIMIT 1`,
        [cuentaId, String(mensaje.respondeA), String(lectura.conversacionId), [...NOMBRES_PLANTILLAS_AUTORIZACION]],
      );
      return filas.rows[0] ? { envio: filas.rows[0], atribucion: 'in_reply_to' } : null;
    }
    // 2. Responde a un mensaje (`context.id`) que Chatwoot no encontró en esta conversación.
    //    El CRM no guarda el wamid de su envío: no puede probar que ese `context.id` sea la
    // plantilla de autorización. «Sí, acepto» no cuenta («solo con plantilla»).
    //    «No, gracias» sí (V-7): se atribuye al último envío del CRM de la plantilla de
    //    autorización a ese teléfono (cliente o lead con ese hash) anterior a la respuesta.
    const esRechazo = NOMBRES_PLANTILLAS_AUTORIZACION.some(nombre => decisionDeBoton(mensaje.texto, nombre) === 'rechazada');
    if (!esRechazo || !lectura.identidadHash) return null;
    const filas = await this.db.query<EnvioDeAutorizacion>(
      `SELECT e.id, e.plantilla_nombre, e.contenido_cifrado
       FROM envios_campana e
       WHERE e.cuenta_id = $1 AND e.estado = 'enviado' AND e.plantilla_nombre = ANY($3::text[])
         AND e.enviado_en IS NOT NULL AND e.enviado_en <= $4
         AND (e.cliente_id IN (SELECT p.id FROM clientes p WHERE p.cuenta_id = $1 AND p.telefono_hash = $2)
           OR e.lead_id IN (SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND l.telefono_hash = $2))
       ORDER BY e.enviado_en DESC, e.id DESC
       LIMIT 1`,
      [cuentaId, lectura.identidadHash, [...NOMBRES_PLANTILLAS_AUTORIZACION], new Date(mensaje.en)],
    );
    return filas.rows[0] ? { envio: filas.rows[0], atribucion: 'ultimo_envio_al_telefono' } : null;
  }

  /** Ids de clientes y leads de la cuenta con ese teléfono (hash), para la auditoría. Sin nombres ni teléfono. */
  private async personasDe(cuentaId: string, telefonoHash: string): Promise<{ tipo: 'cliente' | 'lead'; id: string }[]> {
    const filas = await this.db.query<{ tipo: 'cliente' | 'lead'; id: string }>(
      `SELECT 'cliente' AS tipo, id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2
       UNION ALL
       SELECT 'lead' AS tipo, id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2
       ORDER BY tipo DESC, id
       LIMIT 20`,
      [cuentaId, telefonoHash],
    );
    return filas.rows;
  }

  /** La cuenta de Chatwoot es la cuenta activa del CRM (misma regla que la baja), con caché de 60 s. */
  private async cuentaDeChatwoot(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuentaCache || ahora >= this.cuentaCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaCache.id;
  }
}
