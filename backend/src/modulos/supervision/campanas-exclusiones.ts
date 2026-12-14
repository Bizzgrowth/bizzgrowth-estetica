import type { ClaveMotivoExclusion, ConteoMotivo } from '../../comun/contratos';
import { CLAVES_MOTIVO_EXCLUSION } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
/** Motivo con el que queda fuera de un envío un dato de ejemplo. */
export const MOTIVO_DEMOSTRACION = 'Dato de ejemplo: no recibe envíos.';
// E-P3X: la lista «ya gestionado» entra en las exclusiones solo con su interruptor encendido.
import { exclusionYaGestionadoEncendida } from '../ya-gestionado/reglas-ya-gestionado';
// la autorización comercial por plantilla, separada del consentimiento de datos.
import { decisionesComerciales, type ModoAutorizacionComercial, motivoComercial } from './campanas-autorizacion';
// el prefijo con el que la carga de una lista marca a sus leads nuevos (`utm_campana`).
import { PREFIJO_CAMPANA_LISTA } from './campanas-lista';

/**
 * Quién no puede recibir un mensaje de campaña, y por qué.
 *
 * Las exclusiones se aplican SIEMPRE encima del público, sea un segmento del
 * ciclo del cliente, un segmento por filtros, por pipeline o una selección
 * manual: elegir a alguien a mano no lo saca de una exclusión.
 *
 * Devuelve solo a los excluidos; quien no aparece puede recibirlo. Ante la
 * duda, fuera: sin registro de consentimiento no hay consentimiento.
 */

/** Los textos de las cinco de siempre. Se guardan en `envios_campana.motivo_exclusion`. */
export const MOTIVOS_EXCLUSION = {
  control: 'Tiene un control pendiente.',
  noContactar: 'Pidió no recibir mensajes.',
  sinConsentimiento: 'Sin consentimiento aceptado en WhatsApp.',
  citaProxima: 'Tiene cita próxima.',
  sinResponder: 'Escribió y espera respuesta.',
} as const;

/**
 * Las dos de: «este ya compró, ya no
 * le voy a hacer remarketing ni nada» [ENT l.333] y «los que ya son
 * asesoría, "bélo, quieto", no le voy a escribir nada» [ENT l.340].
 */
export const MOTIVOS_T19 = {
  etapa: 'Está en una etapa excluida del pipeline.',
  cliente: 'El lead ya es cliente.',
} as const;

/**
 * E-P3X (escenario «uso en P5»): está «vigente» en la
 * lista de exclusión «ya gestionado» (046), por la primera respuesta de una
 * persona del equipo o porque alguien la marcó a mano.
 */
export const MOTIVO_YA_GESTIONADO = 'Ya la gestionó una persona del equipo (lista «ya gestionado»).';

/**
 * la autorización comercial «solo con plantilla»
 * (`campanas-autorizacion.ts`). Ningún texto contiene a otro: `listar`
 * reconstruye las claves de filas viejas buscando el texto.
 */
export const MOTIVOS_AUTORIZACION_COMERCIAL = {
  sinAutorizacionComercial: 'Sin autorización comercial vigente: no ha respondido «Sí, acepto» a la plantilla de autorización.',
  decisionComercial: 'Ya respondió a la plantilla de autorización comercial («Sí, acepto» o «No, gracias»): no se le vuelve a pedir.',
} as const;

/** Texto de cada clave, en el orden en que se muestran y se guardan. */
export const TEXTO_MOTIVO: Readonly<Record<ClaveMotivoExclusion, string>> = {
  ...MOTIVOS_EXCLUSION,
  ...MOTIVOS_AUTORIZACION_COMERCIAL,
  ...MOTIVOS_T19,
  yaGestionado: MOTIVO_YA_GESTIONADO,
  demostracion: MOTIVO_DEMOSTRACION,
};

/**
 * Etapas excluidas por defecto: las de compra y las de asesoría, por
 * su nombre. Con las etapas de la 029 (provisionales hasta) son
 * «Asesoría», «Compra efectiva» y «Ya compró»; «Pendiente de pago» y
 * «Seguimiento» no, porque a esas personas el negocio sí quiere escribirles
 * («los que están pendientes de pago, pues es un remarketing» [ENT l.340]).
 * Cuando contact center entregue sus etapas, esta regla se revisa; cada
 * campaña puede, además, elegir las suyas.
 */
// [: público por defecto de las campañas según la etapa; por defecto excluye Asesoría, pago sin confirmar y Logrado, y NO la «enviar a Asesoría perdida» (reactivación)]
// PIPELINE-AUTO (auditoría), sobre las 12 etapas reales del «Contact center», sin
// tildes y en minúscula: excluye «asesoria», «asesoria promo», «asesorías mes», «pago sin confirmar» y «logrado
// con exito»; no excluye «enviar a asesoria perdida» (no empieza por «asesor»). Siguen excluidas «Compra
// efectiva» y «Ya compró» de la 029.
const ETAPA_DE_COMPRA_O_ASESORIA = /^asesor|compr|^pago sin confirmar|^logrado/;

export function excluidaPorDefecto(nombreEtapa: string): boolean {
  const normal = nombreEtapa.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return ETAPA_DE_COMPRA_O_ASESORIA.test(normal);
}

/** `envios_campana.motivo_exclusion` es varchar(200) (011): si no cabe, se recorta; las claves van completas en `motivos_codigos`. */
const LARGO_MOTIVO = 200;
export function textoDeMotivos(claves: readonly ClaveMotivoExclusion[]): string {
  const texto = claves.map(clave => TEXTO_MOTIVO[clave]).join(' ');
  return texto.length <= LARGO_MOTIVO ? texto : `${texto.slice(0, LARGO_MOTIVO - 1)}…`;
}

/** Cuenta por clave, en el orden de `CLAVES_MOTIVO_EXCLUSION`, solo las que tienen alguno. */
export function contarMotivos(listas: Iterable<readonly ClaveMotivoExclusion[]>): ConteoMotivo[] {
  const cuenta = new Map<ClaveMotivoExclusion, number>();
  for (const lista of listas) for (const clave of new Set(lista)) cuenta.set(clave, (cuenta.get(clave) ?? 0) + 1);
  return CLAVES_MOTIVO_EXCLUSION.filter(clave => cuenta.has(clave)).map(clave => ({
    clave,
    motivo: TEXTO_MOTIVO[clave],
    total: cuenta.get(clave)!,
  }));
}

/** A quién apunta una campaña: un lead o un cliente. */
export interface PersonaCampana {
  tipo: 'lead' | 'cliente';
  id: string;
}

export function clavePersona(persona: PersonaCampana): string {
  return `${persona.tipo}:${persona.id}`;
}

/**
 * Ventana de «escribió y está sin responder» (spec de P5 l.23, caso b). La
 * ventana la define el cliente (`[PENDIENTE CLIENTE]`); 24 h es el
 * valor provisional, el mismo plazo de la ventana de servicio de Meta.
 */
export const VENTANA_SIN_RESPONDER_HORAS = 24;

/**
 * Las dos acciones con las que el CRM guarda la autorización de datos que el
 * agente pide por WhatsApp (`modulos/interno/casos-agente-interno.ts`,
 * `registrarConsentimiento`). Es el único registro verificable de
 * consentimiento que hay en el CRM: no hay otro que consultar.
 */
const CONSENTIMIENTO_ACEPTADO = 'consentimiento_datos_aceptado';
const CONSENTIMIENTO_RECHAZADO = 'consentimiento_datos_rechazado';
/** Canal de las campañas. Es también la clave de `canales_pausados` que mira el corte. */
export const CANAL_CAMPANAS = 'whatsapp';

/** Lo único que se usa de `BaseDatos`. */
type Consulta = Pick<BaseDatos, 'query'>;

/**
 * el público «Control vencido» es para **recordar el control** que se le pasó, no para venderle.
 * dice que no se persigue al cliente por lo pendiente «hasta después del control»: el control que ya se pasó de
 * fecha no puede ser el que lo saca de todas las campañas, porque entonces nadie le recordaría venir. Con
 * `recordatorioControl`, la exclusión «control» solo cuenta los controles que todavía no se han pasado (en curso y dentro
 * de su margen). Todas las demás exclusiones se aplican igual. Lo usa solo la campaña con el segmento del ciclo
 * `control_vencido` (`casos-campanas.ts`); el mensaje lo aprueba otra persona y el panel avisa que debe ser solo para
 * agendar el control.
 */
export interface OpcionesExclusion {
  recordatorioControl?: boolean;
}

/**
 * Calcula las exclusiones de una lista de personas.
 *
 * **Control pendiente**, salvo excepción vigente
 *   aprobada por una persona.
 * **Pidió no recibir mensajes** (opt-out de la spec de P5 l.23):
 * modo de comunicación «no_escribir» o estado «no_contactar», o (,
 * ) una **baja por WhatsApp** activa de su teléfono
 *   (`bajas_campanas`, `campanas-baja.ts`), sea cliente o lead.
 * **Sin consentimiento aceptado en WhatsApp** (spec de P5
 * l.31-35). (el equipo): no se exige con la
 *   plantilla de autorización (`autorizacion = 'pedir'`), que va a toda la
 *   lista del negocio («el negocio responde por su lista, y a quien no tiene
 *   consentimiento solo le llega la petición de autorización»); toda otra
 *   campaña lo sigue exigiendo, además del «Sí, acepto». Cuenta el último registro del titular en ese canal, hecho
 *   como cliente o como el lead que luego se convirtió en él: si lo último
 *   fue un rechazo, o no hay nada, queda fuera.
 * **Autorización comercial** (`campanas-autorizacion.ts`),
 *   por el teléfono al que iría el mensaje. Con `autorizacion = 'exigir'` (toda
 *   campaña): fuera si la última decisión de ese teléfono no es «Sí, acepto» a
 *   la plantilla de autorización. Con `'pedir'` (la propia plantilla de
 *   autorización): fuera si ya respondió «Sí, acepto» o «No, gracias».
 *
 *   **Por qué cambia y por qué el consentimiento de datos se queda.** Hasta el
 * el CRM usaba el consentimiento de datos como autorización
 * comercial (prerrequisito 7 de `envio-campanas.ts`, «No hecho»). la
 *   separa: «Solo con plantilla … Ninguna campaña sale a quien no la haya
 *   aceptado» (Ley 2300/2023 Art. 5 par. 2: las promociones se aceptan «de
 *   manera explícita»). La condición comercial pasa a ser la plantilla. El
 *   consentimiento de datos **sigue** exigiéndose como hasta hoy, porque es
 *   otra finalidad (protección de datos) y quitarlo relajaría una barrera sin
 *   decisión: quien lo revoca deja de recibir campañas aunque hubiera aceptado
 *   las promociones. Se exigen los dos. Decidido por el equipo el
 * «Los dos, y crece solo». Con abierta, tampoco se pide la
 *   autorización comercial a quien no tiene el de datos.
 *   Y se exige en **toda** campaña, no solo en las de categoría MARKETING:
 *   también en las de plantilla UTILITY. Decidido por el equipo el
 * «Sí, todas».
 *   Con el modo por defecto (`exigir`) la aplican también la lista de exclusión
 * para anuncios (`casos-exportacion.ts`) y la vista previa de
 *   segmentos (`casos-campanas-segmentos.ts`): la lista de anuncios excluye a
 *   quien no tiene la autorización comercial. Decidido por el equipo el
 * «Sí, excluirlas».
 * - **Cita próxima** (spec de P5 l.23, caso a): una cita futura propuesta o
 *   confirmada. Ya agendó: un mensaje para que agende es acoso.
 * - **Escribió y sigue sin respuesta** (spec de P5 l.23, caso b): un lead
 *   suyo (convertido o con su mismo teléfono) sin primera respuesta, creado
 *   dentro de `VENTANA_SIN_RESPONDER_HORAS`.
 * **Etapa excluida**: su posición en un pipeline de las asesoras
 *   está en una de `etapasExcluidas`. Para un lead convertido cuenta también
 *   la posición del cliente.
 * **El lead ya es cliente**: `leads.cliente_id` no es nulo.
 * **Ya gestionado**: una inclusión
 *   «vigente» de esa misma persona en `exclusion_ya_gestionado` (046). Solo
 *   con `CRM_EXCLUSION_YA_GESTIONADO` encendido: apagado, ninguna audiencia
 *   cambia. Es de la persona marcada y no se hereda entre lead y cliente
 *   (ver `reglas-ya-gestionado.ts`).
 *
 * Un lead hereda del cliente en que se convirtió el control, el «no
 * contactar» y la cita próxima.
 */
export async function calcularExclusiones(
  db: Consulta,
  cuentaId: string,
  personas: readonly PersonaCampana[],
  etapasExcluidas: readonly string[],
  entorno: NodeJS.ProcessEnv = process.env,
  autorizacion: ModoAutorizacionComercial = 'exigir',
  opciones: OpcionesExclusion = {},
): Promise<Map<string, ClaveMotivoExclusion[]>> {
  const motivos = new Map<string, Set<ClaveMotivoExclusion>>();
  const anotar = (persona: PersonaCampana, clave: ClaveMotivoExclusion) => {
    const llave = clavePersona(persona);
    const conjunto = motivos.get(llave) ?? new Set<ClaveMotivoExclusion>();
    conjunto.add(clave);
    motivos.set(llave, conjunto);
  };

  // (decidido por el equipo): la plantilla de autorización (`pedir`) va a toda la lista de la
  // negocio, también a quien no tiene registrado el consentimiento de datos; toda otra campaña lo sigue exigiendo.
  const exigeConsentimiento = autorizacion !== 'pedir';
  const clienteIds = [...new Set(personas.filter(p => p.tipo === 'cliente').map(p => p.id))];
  const leadIds = [...new Set(personas.filter(p => p.tipo === 'lead').map(p => p.id))];

  // Los leads y el cliente en que se convirtieron.
  const leads = leadIds.length
    ? (
        await db.query<{ id: string; cliente_id: string | null; sin_responder: boolean; telefono_hash: string | null; de_lista: boolean }>(
          `SELECT id, cliente_id, telefono_hash,
                  (primera_respuesta_en IS NULL AND creado_en > now() - make_interval(hours => $3)) AS sin_responder,
                  -- el lead lo creó la carga de una lista (campanas-lista.ts) o de una base a Chatwoot
                  -- (carga-base, «Base: …»), no un mensaje de la persona.
                  (utm_origen = 'otro' AND (utm_campana LIKE $4 OR utm_campana LIKE 'Base: %')) AS de_lista
           FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
          [cuentaId, leadIds, VENTANA_SIN_RESPONDER_HORAS, `${PREFIJO_CAMPANA_LISTA}%`],
        )
      ).rows
    : [];
  const clienteDeLead = new Map(leads.filter(l => l.cliente_id).map(l => [l.id, l.cliente_id!]));
  const todosLosClientes = [...new Set([...clienteIds, ...clienteDeLead.values()])];

  // Lo que se mira por cliente (propio o del lead convertido).
  const porCliente = new Map<string, Set<ClaveMotivoExclusion>>();
  const anotarCliente = (clienteId: string, clave: ClaveMotivoExclusion) => {
    const conjunto = porCliente.get(clienteId) ?? new Set<ClaveMotivoExclusion>();
    conjunto.add(clave);
    porCliente.set(clienteId, conjunto);
  };

  if (todosLosClientes.length > 0) {
    // en el recordatorio del control vencido solo cuenta un control que todavía no se pasó (ver
    // `OpcionesExclusion`); en toda otra campaña, cualquier control pendiente, como siempre.
    const conControl = await db.query<{ cliente_id: string }>(
      `SELECT s.cliente_id FROM clientes_sin_acoso s
       WHERE s.cuenta_id = $1 AND s.cliente_id = ANY($2::uuid[])
         AND NOT EXISTS (
           SELECT 1 FROM excepciones_acoso x
           WHERE x.cuenta_id = s.cuenta_id AND x.cliente_id = s.cliente_id AND x.vence_en > now()
         )
         AND (NOT $3::boolean OR EXISTS (
           SELECT 1 FROM tareas_protocolo t JOIN instancias_protocolo i ON i.id = t.instancia_id
           WHERE i.cuenta_id = s.cuenta_id AND i.cliente_id = s.cliente_id AND i.estado = 'en_curso'
             AND t.tipo = 'control' AND t.estado IN ('pendiente', 'enviada') AND t.ventana_hasta >= now()))`,
      [cuentaId, todosLosClientes, opciones.recordatorioControl === true],
    );
    for (const fila of conControl.rows) anotarCliente(fila.cliente_id, 'control');

    const noContactar = await db.query<{ id: string }>(
      `SELECT id FROM clientes
       WHERE cuenta_id = $1 AND id = ANY($2::uuid[])
         AND (estado = 'no_contactar' OR modo_comunicacion = 'no_escribir')`,
      [cuentaId, todosLosClientes],
    );
    for (const fila of noContactar.rows) anotarCliente(fila.id, 'noContactar');

    // baja por WhatsApp (palabra clave) de su teléfono.
    const conBaja = await db.query<{ id: string }>(
      `SELECT p.id FROM clientes p
       WHERE p.cuenta_id = $1 AND p.id = ANY($2::uuid[])
         AND EXISTS (
           SELECT 1 FROM bajas_campanas b
           WHERE b.cuenta_id = p.cuenta_id AND b.telefono_hash = p.telefono_hash AND b.levantada_en IS NULL
         )`,
      [cuentaId, todosLosClientes],
    );
    for (const fila of conBaja.rows) anotarCliente(fila.id, 'noContactar');

    const conCita = await db.query<{ cliente_id: string }>(
      `SELECT DISTINCT cliente_id FROM citas
       WHERE cuenta_id = $1 AND cliente_id = ANY($2::uuid[])
         AND inicio > now() AND estado IN ('propuesta', 'confirmada_local')`,
      [cuentaId, todosLosClientes],
    );
    for (const fila of conCita.rows) anotarCliente(fila.cliente_id, 'citaProxima');
  }

  if (clienteIds.length > 0) {
    const conConsentimiento = await db.query<{ cliente_id: string }>(
      `SELECT ultimo.cliente_id FROM (
         SELECT DISTINCT ON (p.id) p.id AS cliente_id, a.accion
         FROM clientes p
         JOIN auditoria a
           ON a.cuenta_id = p.cuenta_id
          AND a.accion IN ($3, $4)
          AND a.despues->>'canal' = $5
          AND (
            (a.recurso = 'cliente' AND a.recurso_id = p.id)
            OR (a.recurso = 'lead' AND a.recurso_id IN (
              SELECT l.id FROM leads l WHERE l.cuenta_id = p.cuenta_id AND l.cliente_id = p.id
            ))
          )
         WHERE p.cuenta_id = $1 AND p.id = ANY($2::uuid[])
         ORDER BY p.id, a.ocurrido_en DESC, a.id DESC
       ) ultimo
       WHERE ultimo.accion = $3`,
      [cuentaId, clienteIds, CONSENTIMIENTO_ACEPTADO, CONSENTIMIENTO_RECHAZADO, CANAL_CAMPANAS],
    );
    const aceptados = new Set(conConsentimiento.rows.map(fila => fila.cliente_id));
    for (const clienteId of clienteIds) {
      if (exigeConsentimiento && !aceptados.has(clienteId)) anotar({ tipo: 'cliente', id: clienteId }, 'sinConsentimiento');
    }

    const sinResponder = await db.query<{ id: string }>(
      `SELECT p.id FROM clientes p
       WHERE p.cuenta_id = $1 AND p.id = ANY($2::uuid[])
         AND EXISTS (
           SELECT 1 FROM leads l
           WHERE l.cuenta_id = p.cuenta_id
             AND (l.cliente_id = p.id OR l.telefono_hash = p.telefono_hash)
             AND l.primera_respuesta_en IS NULL
             AND l.creado_en > now() - make_interval(hours => $3)
         )`,
      [cuentaId, clienteIds, VENTANA_SIN_RESPONDER_HORAS],
    );
    for (const fila of sinResponder.rows) anotar({ tipo: 'cliente', id: fila.id }, 'sinResponder');
  }

  if (leadIds.length > 0) {
    // baja por WhatsApp (palabra clave) del teléfono del lead.
    const leadsConBaja = await db.query<{ id: string }>(
      `SELECT l.id FROM leads l
       WHERE l.cuenta_id = $1 AND l.id = ANY($2::uuid[])
         AND EXISTS (
           SELECT 1 FROM bajas_campanas b
           WHERE b.cuenta_id = l.cuenta_id AND b.telefono_hash = l.telefono_hash AND b.levantada_en IS NULL
         )`,
      [cuentaId, leadIds],
    );
    for (const fila of leadsConBaja.rows) anotar({ tipo: 'lead', id: fila.id }, 'noContactar');

    // Consentimiento del lead: el último registro hecho como ese lead o, si ya
    // se convirtió, como su cliente.
    const conConsentimiento = await db.query<{ lead_id: string }>(
      `SELECT ultimo.lead_id FROM (
         SELECT DISTINCT ON (l.id) l.id AS lead_id, a.accion
         FROM leads l
         JOIN auditoria a
           ON a.cuenta_id = l.cuenta_id
          AND a.accion IN ($3, $4)
          AND a.despues->>'canal' = $5
          AND (
            (a.recurso = 'lead' AND a.recurso_id = l.id)
            OR (l.cliente_id IS NOT NULL AND a.recurso = 'cliente' AND a.recurso_id = l.cliente_id)
          )
         WHERE l.cuenta_id = $1 AND l.id = ANY($2::uuid[])
         ORDER BY l.id, a.ocurrido_en DESC, a.id DESC
       ) ultimo
       WHERE ultimo.accion = $3`,
      [cuentaId, leadIds, CONSENTIMIENTO_ACEPTADO, CONSENTIMIENTO_RECHAZADO, CANAL_CAMPANAS],
    );
    const aceptados = new Set(conConsentimiento.rows.map(fila => fila.lead_id));
    for (const lead of leads) {
      const persona: PersonaCampana = { tipo: 'lead', id: lead.id };
      if (exigeConsentimiento && !aceptados.has(lead.id)) anotar(persona, 'sinConsentimiento');
      // con la plantilla de autorización, quien llegó por una lista no «escribió y espera respuesta»: nunca escribió.
      if (lead.sin_responder && !(autorizacion === 'pedir' && lead.de_lista)) anotar(persona, 'sinResponder');
      if (lead.cliente_id) anotar(persona, 'cliente');
    }
  }

  // la autorización comercial del teléfono al que iría el mensaje (el del
  // cliente o el del lead, que es el que usa `enviarUno`). Sin teléfono, no hay
  // autorización posible.
  if (clienteIds.length > 0 || leads.length > 0) {
    const clientesConTelefono = clienteIds.length
      ? (
          await db.query<{ id: string; telefono_hash: string | null }>(
            `SELECT id, telefono_hash FROM clientes WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
            [cuentaId, clienteIds],
          )
        ).rows
      : [];
    const telefonoDe = new Map<string, string | null>([
      ...clientesConTelefono.map(p => [clavePersona({ tipo: 'cliente', id: p.id }), p.telefono_hash] as const),
      ...leads.map(l => [clavePersona({ tipo: 'lead', id: l.id }), l.telefono_hash] as const),
    ]);
    const decisiones = await decisionesComerciales(
      db,
      cuentaId,
      [...telefonoDe.values()].filter((h): h is string => Boolean(h)),
    );
    const objetivo: PersonaCampana[] = [
      ...clienteIds.map(id => ({ tipo: 'cliente' as const, id })),
      ...leads.map(l => ({ tipo: 'lead' as const, id: l.id })),
    ];
    for (const persona of objetivo) {
      const hash = telefonoDe.get(clavePersona(persona)) ?? null;
      const clave = motivoComercial(autorizacion, hash ? (decisiones.get(hash) ?? null) : null);
      if (clave) anotar(persona, clave);
    }
  }

  for (const clienteId of clienteIds) {
    for (const clave of porCliente.get(clienteId) ?? []) anotar({ tipo: 'cliente', id: clienteId }, clave);
  }
  for (const [leadId, clienteId] of clienteDeLead) {
    for (const clave of porCliente.get(clienteId) ?? []) anotar({ tipo: 'lead', id: leadId }, clave);
  }

  // la etapa del pipeline de las asesoras.
  if (etapasExcluidas.length > 0 && (leadIds.length > 0 || todosLosClientes.length > 0)) {
    const enEtapa = await db.query<{ lead_id: string | null; cliente_id: string | null }>(
      `SELECT lead_id, cliente_id FROM pipeline_posiciones
       WHERE cuenta_id = $1 AND etapa_id = ANY($2::uuid[])
         AND (lead_id = ANY($3::uuid[]) OR cliente_id = ANY($4::uuid[]))`,
      [cuentaId, [...etapasExcluidas], leadIds, todosLosClientes],
    );
    const clientesEnEtapa = new Set<string>();
    for (const fila of enEtapa.rows) {
      if (fila.lead_id) anotar({ tipo: 'lead', id: fila.lead_id }, 'etapa');
      if (fila.cliente_id) clientesEnEtapa.add(fila.cliente_id);
    }
    for (const clienteId of clienteIds) if (clientesEnEtapa.has(clienteId)) anotar({ tipo: 'cliente', id: clienteId }, 'etapa');
    for (const [leadId, clienteId] of clienteDeLead) if (clientesEnEtapa.has(clienteId)) anotar({ tipo: 'lead', id: leadId }, 'etapa');
  }

  // E-P3X: la lista «ya gestionado», por defecto en toda audiencia, con el interruptor encendido.
  if (exclusionYaGestionadoEncendida(entorno) && (leadIds.length > 0 || clienteIds.length > 0)) {
    const vigentes = await db.query<{ lead_id: string | null; cliente_id: string | null }>(
      `SELECT lead_id, cliente_id FROM exclusion_ya_gestionado
       WHERE cuenta_id = $1 AND estado = 'vigente'
         AND (lead_id = ANY($2::uuid[]) OR cliente_id = ANY($3::uuid[]))`,
      [cuentaId, leadIds, clienteIds],
    );
    for (const fila of vigentes.rows) {
      if (fila.lead_id) anotar({ tipo: 'lead', id: fila.lead_id }, 'yaGestionado');
      if (fila.cliente_id) anotar({ tipo: 'cliente', id: fila.cliente_id }, 'yaGestionado');
    }
  }

  const ordenado = new Map<string, ClaveMotivoExclusion[]>();
  for (const [llave, conjunto] of motivos) {
    ordenado.set(llave, CLAVES_MOTIVO_EXCLUSION.filter(clave => conjunto.has(clave)));
  }
  return ordenado;
}

/**
 * Las etapas que excluye una campaña: las que eligió una persona
 * (`exclusion_etapas_propia`) o las de por defecto de la cuenta. Incluye las
 * de pipelines desactivados: una persona que sigue en uno también compró.
 */
export async function etapasExcluidasDe(
  db: Consulta,
  cuentaId: string,
  campana: { id: string; exclusion_etapas_propia: boolean } | null,
): Promise<string[]> {
  if (campana?.exclusion_etapas_propia) {
    const propias = await db.query<{ etapa_id: string }>(
      `SELECT x.etapa_id FROM campanas_etapas_excluidas x
       JOIN pipeline_etapas e ON e.id = x.etapa_id
       JOIN pipelines p ON p.id = e.pipeline_id AND p.cuenta_id = $1
       WHERE x.campana_id = $2`,
      [cuentaId, campana.id],
    );
    return propias.rows.map(fila => fila.etapa_id);
  }
  return etapasPorDefecto(db, cuentaId);
}

export async function etapasPorDefecto(db: Consulta, cuentaId: string): Promise<string[]> {
  const todas = await db.query<{ id: string; nombre: string }>(
    `SELECT e.id, e.nombre FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id WHERE p.cuenta_id = $1`,
    [cuentaId],
  );
  return todas.rows.filter(fila => excluidaPorDefecto(fila.nombre)).map(fila => fila.id);
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lista de etapas de la cuenta. Vacía es válido: «no excluir ninguna
 * etapa» es una decisión que se puede tomar a sabiendas.
 */
export async function leerEtapasDeCuenta(
  db: Consulta,
  cuentaId: string,
  valor: unknown,
  detalles: { campo: string; mensaje: string }[],
): Promise<string[]> {
  if (!Array.isArray(valor) || valor.length > 200 || valor.some(x => typeof x !== 'string' || !ES_UUID.test(x))) {
    detalles.push({ campo: 'etapasExcluidas', mensaje: 'Una lista de etapas.' });
    return [];
  }
  const unicas = [...new Set((valor as string[]).map(x => x.toLowerCase()))];
  if (unicas.length === 0) return [];
  const propias = await db.query<{ id: string }>(
    `SELECT e.id FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id
     WHERE p.cuenta_id = $1 AND e.id = ANY($2::uuid[])`,
    [cuentaId, unicas],
  );
  if (propias.rows.length !== unicas.length) {
    detalles.push({ campo: 'etapasExcluidas', mensaje: 'Una de las etapas ya no existe.' });
    return [];
  }
  return unicas;
}
