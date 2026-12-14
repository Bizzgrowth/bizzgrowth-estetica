import { createHash, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  PROFUNDIDAD_CADENA_MAX,
  TIPOS_ACCION_ETIQUETA,
  type EditarReglaEtiquetaEntrada,
  type TipoAccionEtiqueta,
  type UltimoEventoEtiquetaVista,
} from '../../comun/contratos';
import { interruptorDelPanelEncendido } from '../interruptores/estado';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { MAX_INTENTOS, validarEtiqueta, validarUrlWebhook } from './acciones-etapa';
import { booleano, cuerpoObjeto, idDeCampo, texto } from './validar-pipeline';

/**
 * Acciones al AÑADIRSE una etiqueta en Chatwoot ( «al cambiar de etapa o
 * de etiqueta»;;, migración 035): reglas puras de la
 * configuración, la lectura del cambio de etiquetas que manda Chatwoot, el
 * corte de bucles y el encolado dentro de la transacción del evento.
 *
 * Van APAGADAS: el receptor (interruptor `acciones_etiqueta` de Pipeline, 195;
 * `CRM_ACCIONES_ETIQUETA=apagado` lo frena) y, además, el ejecutor (las
 * acciones de etapa, 180). Solo con los dos encendidos se encola algo.
 */

type Cliente = Pick<PoolClient, 'query'>;

//****  Interruptor y configuración del receptor  ****//

/** Lo que decidió el negocio, con el freno del servidor (`CRM_ACCIONES_ETIQUETA=apagado`). */
export function accionesEtiquetaEncendidas(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorDelPanelEncendido('acciones_etiqueta', entorno);
}

/**
 * Secreto con el que Chatwoot firma el webhook de cuenta (`webhooks.secret`,
 * `has_secure_token`: lo genera Chatwoot y lo devuelve su API; lo copia al
 * `.env` del CRM `registrar-webhook-crm.sh`). Variable propia, distinta de la
 * antigua `CHATWOOT_WEBHOOK_SECRETO` (del agent bot que vivía en el CRM hasta
 * ADR-018), para que un valor viejo no autentique nada aquí.
 */
export const SECRETO_RECEPTOR = 'CRM_CHATWOOT_WEBHOOK_SECRETO';
/** Bandejas de Chatwoot que se procesan, separadas por comas (p. ej. `4`). Vacía: ninguna. */
export const BANDEJAS_RECEPTOR = 'CRM_ACCIONES_ETIQUETA_BANDEJAS';
/** Un secreto más corto no se acepta (Chatwoot genera 24 caracteres). */
export const SECRETO_MIN = 16;

export interface ConfiguracionReceptor {
  /** `null`: sin secreto (o demasiado corto) se rechaza todo con 401. */
  secreto: string | null;
  /** `CHATWOOT_CUENTA_ID`: la única cuenta de Chatwoot que se procesa. */
  cuentaChatwoot: number | null;
  bandejas: number[];
}

export function configuracionReceptor(entorno: NodeJS.ProcessEnv = process.env): ConfiguracionReceptor {
  const secreto = (entorno[SECRETO_RECEPTOR] ?? '').trim();
  const cuenta = Number((entorno['CHATWOOT_CUENTA_ID'] ?? '').trim());
  const bandejas = (entorno[BANDEJAS_RECEPTOR] ?? '')
    .split(',')
    .map(b => b.trim())
    .filter(b => /^[0-9]+$/.test(b))
    .map(Number)
    .filter(b => Number.isSafeInteger(b) && b > 0);
  return {
    secreto: secreto.length >= SECRETO_MIN ? secreto : null,
    cuentaChatwoot: Number.isSafeInteger(cuenta) && cuenta > 0 ? cuenta : null,
    bandejas: [...new Set(bandejas)].sort((a, b) => a - b),
  };
}

//****  Configuración de una regla  ****//

const NOMBRE_REGLA_MAX = 80;

export interface ReglaValidada {
  etiqueta: string;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  /** `mover_etapa`. */
  etapaId: string | null;
  /** `webhook`. */
  url: string | null;
}

export function validarCrearRegla(cuerpo: unknown): ReglaValidada {
  const c = cuerpoObjeto(cuerpo);
  const tipo = c['tipo'];
  if (typeof tipo !== 'string' || !(TIPOS_ACCION_ETIQUETA as readonly string[]).includes(tipo)) {
    throw new ErrorValidacion('Elige qué hace la regla.', [{ campo: 'tipo', mensaje: `Uno de: ${TIPOS_ACCION_ETIQUETA.join(', ')}.` }]);
  }
  const etiqueta = validarEtiqueta(c['etiqueta']);
  const nombre = texto(c['nombre'], 'nombre', NOMBRE_REGLA_MAX, 'el nombre de la regla');
  const vacio = (v: unknown) => v === undefined || v === null || v === '';
  if (tipo === 'mover_etapa') {
    if (!vacio(c['url'])) throw new ErrorValidacion('Mover a una etapa no lleva URL.', [{ campo: 'url', mensaje: 'Solo para webhooks.' }]);
    return { etiqueta, tipo, nombre, etapaId: idDeCampo(c['etapaId'], 'etapaId', 'Elige la etapa destino.'), url: null };
  }
  if (!vacio(c['etapaId'])) throw new ErrorValidacion('Un webhook no lleva etapa.', [{ campo: 'etapaId', mensaje: 'Solo para mover.' }]);
  return { etiqueta, tipo: 'webhook', nombre, etapaId: null, url: validarUrlWebhook(c['url']) };
}

export function validarEditarRegla(cuerpo: unknown): EditarReglaEtiquetaEntrada {
  const c = cuerpoObjeto(cuerpo);
  const salida: EditarReglaEtiquetaEntrada = {};
  if (c['nombre'] !== undefined) salida.nombre = texto(c['nombre'], 'nombre', NOMBRE_REGLA_MAX, 'el nombre de la regla');
  if (c['activa'] !== undefined) salida.activa = booleano(c['activa'], 'activa');
  if ('tipo' in c || 'etiqueta' in c || 'url' in c || 'etapaId' in c) {
    throw new ErrorValidacion('Lo que hace una regla no se cambia: bórrala y crea otra.', [{ campo: 'tipo', mensaje: 'No editable.' }]);
  }
  if (Object.keys(salida).length === 0) {
    throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
  }
  return salida;
}

//****  El cambio de etiquetas que manda Chatwoot  ****//

const ETIQUETA = /^[a-z0-9][a-z0-9_-]{0,49}$/;

function listaEtiquetas(valor: unknown): string[] {
  if (!Array.isArray(valor)) return [];
  const limpias = valor
    .filter((v): v is string => typeof v === 'string')
    .map(v => v.trim().toLowerCase())
    .filter(v => ETIQUETA.test(v));
  return [...new Set(limpias)];
}

/**
 * Etiquetas añadidas y quitadas, de `changed_attributes` de un
 * `conversation_updated` de Chatwoot 4.17.1:
 * `[{ "label_list": { "previous_value": [...], "current_value": [...] } }]`
 * (`app/listeners/base_listener.rb:32-38`; `label_list` está en
 * `Conversation#list_of_keys`, `app/models/conversation.rb:343-345`). También
 * se acepta la forma de objeto. `null` si el evento no cambió las etiquetas.
 * Solo se quedan las que tienen forma de etiqueta (como las de las reglas).
 */
export function cambioDeEtiquetas(cambios: unknown): { anadidas: string[]; quitadas: string[]; actuales: string[] } | null {
  const elementos = Array.isArray(cambios) ? cambios : cambios && typeof cambios === 'object' ? [cambios] : [];
  for (const elemento of elementos) {
    if (!elemento || typeof elemento !== 'object') continue;
    const lista = (elemento as Record<string, unknown>)['label_list'];
    if (!lista || typeof lista !== 'object') continue;
    const antes = listaEtiquetas((lista as Record<string, unknown>)['previous_value']);
    const despues = listaEtiquetas((lista as Record<string, unknown>)['current_value']);
    return {
      anadidas: despues.filter(e => !antes.includes(e)).sort(),
      quitadas: antes.filter(e => !despues.includes(e)).sort(),
      // las que quedaron (la temperatura a mano mira si queda alguna de temperatura).
      actuales: [...despues].sort(),
    };
  }
  return null;
}

/**
 * Huella del evento: la conversación, su `updated_at` (cambia en cada
 * guardado) y el cambio de etiquetas. Sin `updated_at`, el cuerpo entero.
 */
export function huellaEvento(datos: { conversacionId: number; actualizado: unknown; anadidas: readonly string[]; quitadas: readonly string[]; cuerpoCrudo: string }): string {
  const marca = typeof datos.actualizado === 'number' || typeof datos.actualizado === 'string'
    ? String(datos.actualizado)
    : `cuerpo:${createHash('sha256').update(datos.cuerpoCrudo).digest('hex')}`;
  return createHash('sha256')
    .update(JSON.stringify([datos.conversacionId, marca, datos.anadidas, datos.quitadas]))
    .digest('hex');
}

//****  Bucles: lo que el propio CRM pone dentro de una cadena  ****//

/**
 * Una marca vale 10 minutos: lo que tarda de sobra Chatwoot en devolver el
 * `conversation_updated` de la etiqueta que acaba de poner el CRM. Una marca
 * que nadie consume (la etiqueta ya estaba, así que Chatwoot no avisa) caduca
 * sola; mientras vive solo puede CORTAR una regla, nunca dispararla.
 */
export const MARCA_VIGENCIA_MS = 10 * 60_000;

/**
 * Antes de poner una etiqueta dentro de una cadena de reglas (la acción de
 * etapa de una persona que movió una regla de etiqueta), se anota con esa
 * cadena. Sin cadena (lo movió una persona) no se anota: lo que dispare es el
 * comienzo de una cadena nueva.
 */
export async function registrarMarca(
  db: { query(texto: string, params?: unknown[]): Promise<unknown> },
  datos: { cuentaId: string; conversacionId: number; etiqueta: string; cadena: readonly string[]; ahora: Date },
): Promise<void> {
  if (datos.cadena.length === 0) return;
  await db.query(
    `INSERT INTO etiqueta_marcas_crm (id, cuenta_id, chatwoot_conversacion_id, etiqueta, cadena_reglas, creado_en, expira_en)
     VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7)`,
    [randomUUID(), datos.cuentaId, datos.conversacionId, datos.etiqueta, [...datos.cadena], datos.ahora.toISOString(), new Date(datos.ahora.getTime() + MARCA_VIGENCIA_MS).toISOString()],
  );
}

/** La cadena de la etiqueta que acaba de añadirse, si la puso el CRM (y la marca se gasta); si no, vacía. */
export async function consumirMarca(cliente: Cliente, cuentaId: string, conversacionId: number, etiqueta: string, ahora: Date): Promise<string[]> {
  const r = await cliente.query<{ cadena_reglas: string[] | string }>(
    `DELETE FROM etiqueta_marcas_crm WHERE id = (
       SELECT id FROM etiqueta_marcas_crm
       WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND etiqueta = $3 AND expira_en > $4
       ORDER BY creado_en DESC, id LIMIT 1
       FOR UPDATE SKIP LOCKED)
     RETURNING cadena_reglas`,
    [cuentaId, conversacionId, etiqueta, ahora.toISOString()],
  );
  return arregloUuid(r.rows[0]?.cadena_reglas);
}

/** `uuid[]` de PostgreSQL: un arreglo (pg, PGlite) o su texto `{a,b}`. */
export function arregloUuid(valor: unknown): string[] {
  if (Array.isArray(valor)) return valor.map(String);
  if (typeof valor === 'string') {
    const dentro = valor.replace(/^\{|\}$/g, '').trim();
    return dentro === '' ? [] : dentro.split(',').map(v => v.trim().replace(/^"|"$/g, ''));
  }
  return [];
}

/**
 * ¿Se dispara esta regla en esta cadena? Nunca la misma regla dos veces en una
 * cadena, y nunca más de {@link PROFUNDIDAD_CADENA_MAX} reglas seguidas.
 */
export function cadenaPermite(cadena: readonly string[], reglaId: string): boolean {
  return !cadena.includes(reglaId) && cadena.length < PROFUNDIDAD_CADENA_MAX;
}

//****  Encolar, dentro de la transacción del evento  ****//

interface FilaReglaActiva {
  id: string;
}

/**
 * Encola las reglas ACTIVAS de una etiqueta añadida, una por regla, con el
 * cliente de la transacción del evento. Las que corta la cadena no se
 * encolan (se cuentan). Quien llama decide si los interruptores están
 * encendidos. Una regla se encola una sola vez por evento.
 */
export async function encolarAccionesDeEtiqueta(
  cliente: Cliente,
  datos: { cuentaId: string; eventoId: string; conversacionId: number; etiqueta: string; cadena: readonly string[] },
): Promise<{ encoladas: number; cortadas: number }> {
  const reglas = await cliente.query<FilaReglaActiva>(
    `SELECT id FROM etiqueta_reglas WHERE cuenta_id = $1 AND etiqueta = $2 AND activa ORDER BY creado_en, id`,
    [datos.cuentaId, datos.etiqueta],
  );
  let encoladas = 0;
  let cortadas = 0;
  for (const regla of reglas.rows) {
    if (!cadenaPermite(datos.cadena, regla.id)) {
      cortadas += 1;
      continue;
    }
    const cadena = [...datos.cadena, regla.id];
    const r = await cliente.query(
      `INSERT INTO etiqueta_acciones_pendientes (
         id, cuenta_id, evento_id, regla_id, tipo, nombre, etiqueta, pipeline_id, pipeline_nombre, etapa_id, etapa_nombre, url,
         chatwoot_conversacion_id, cadena_reglas, profundidad, max_intentos)
       SELECT gen_random_uuid(), r.cuenta_id, $2::uuid, r.id, r.tipo, r.nombre, r.etiqueta, r.pipeline_id, p.nombre, r.etapa_id, e.nombre, r.url,
              $3::integer, $4::uuid[], $5::integer, $6::integer
       FROM etiqueta_reglas r
       LEFT JOIN pipelines p ON p.id = r.pipeline_id
       LEFT JOIN pipeline_etapas e ON e.id = r.etapa_id
       WHERE r.id = $1::uuid AND r.activa
       ON CONFLICT (evento_id, regla_id) DO NOTHING`,
      [regla.id, datos.eventoId, datos.conversacionId, cadena, cadena.length, MAX_INTENTOS],
    );
    encoladas += r.rowCount ?? 0;
  }
  return { encoladas, cortadas };
}

//****  Lo último que llegó al receptor (para la pantalla)  ****//

/**
 * En memoria del proceso (la API): qué llegó la última vez, si pasó la firma
 * y qué se hizo. Se pierde al reiniciar; no guarda nada del cuerpo.
 */
@Injectable()
export class RegistroReceptorEtiquetas {
  private ultimo: UltimoEventoEtiquetaVista | null = null;

  anotar(evento: { autenticado: boolean; procesado: boolean; motivo: string | null }, ahora: Date = new Date()): void {
    this.ultimo = { recibidoEn: ahora.toISOString(), ...evento };
  }

  ultimoEvento(): UltimoEventoEtiquetaVista | null {
    return this.ultimo;
  }
}
