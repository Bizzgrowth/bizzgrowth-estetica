import { BadGatewayException, BadRequestException, Body, Controller, HttpCode, Inject, Logger, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import type { ContextoAgente } from '../comun/contratos';
import { CerebroHerramientas, type ResultadoRevisionDatos } from '../cerebro/cerebro';
import { mensajesDelCliente, motivoParaRechazar } from '../llm/extraer-datos';
import { BaseDatos } from '../nucleo/base-datos';
import { PUERTO_CHATWOOT, type PuertoChatwoot } from '../turnos/puertos';
import { GuardiaServicioAgente } from './prompt-interno';

/** Las rutas, para el script y las pruebas. */
export const RUTA_REVISAR_DATOS = 'interno/revisar-datos';

/** Hasta dónde se mira atrás al listar y al leer una conversación. */
export const DIAS_REVISION_POR_DEFECTO = 14;
export const DIAS_REVISION_MAXIMO = 60;
/** Cuántas conversaciones devuelve la lista como mucho. */
export const TOPE_LISTA_REVISION = 2_000;
/** Mensajes de Chatwoot que se leen de una conversación. */
const LECTURA_REVISION = 200;
const PLAZO_LECTURA_MS = 6_000;

export interface RespuestaRevisionDatos extends Omit<ResultadoRevisionDatos, 'motivo'> {
  conversacion: string;
  aplicado: boolean;
  motivo: ResultadoRevisionDatos['motivo'] | 'sin_conversacion' | 'revocacion';
}

/**
 * Revisión de datos («que los datos los guarde el agente, no un script de etiquetas»):
 *
 *  · `POST /interno/revisar-datos/lista`, cuerpo `{ dias }` → `{ conversaciones }`: las conversaciones del agente con una
 *    persona del CRM y actividad en los últimos `dias` (14 por defecto), sin las de una autorización
 *    revocada.
 *  · `POST /interno/revisar-datos`, cuerpo `{ conversacion, aplicar }`: el AGENTE (el modelo con registrar_datos y
 *    buscar_servicio, `CerebroHerramientas.revisarDatos`) lee lo que el cliente escribió en Chatwoot y registra en su
 *    ficha lo que falta. Sin `aplicar: true`, simula. NUNCA le escribe al cliente ni toca etiquetas, asignación ni el
 *    estado de la IA. Devuelve los NOMBRES de los campos, nunca los valores.
 *
 * Mismas capas que `POST /interno/extraer-datos`: token de servicio (`GuardiaServicioAgente`), Caddy no la publica y solo se
 * llama desde la red interna (el script `revisar-datos-conversaciones.js`, dentro del contenedor del agente). El corte del
 * CRM no se consulta aquí (pedir el contexto sin el celular podría abrir un lead): quien lo corre no aplica con el corte
 * activo. El registro no lleva datos del cliente.
 */
@Controller(RUTA_REVISAR_DATOS)
@UseGuards(GuardiaServicioAgente)
export class ControladorRevisarDatos {
  private readonly log = new Logger('RevisarDatos');

  constructor(
    @Inject(CerebroHerramientas) private readonly cerebro: CerebroHerramientas,
    @Inject(PUERTO_CHATWOOT) private readonly chatwoot: Pick<PuertoChatwoot, 'leerMensajes'>,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
  ) {}

  @Post('lista')
  @HttpCode(200)
  async lista(@Body() cuerpo: unknown): Promise<{ conversaciones: string[] }> {
    const dias = diasDeLaPeticion(cuerpo);
    const filas = await this.db.query<{ id: string }>(
      `SELECT chatwoot_conversacion_id::text AS id FROM conversaciones
        WHERE persona_id IS NOT NULL AND consentimiento <> 'rechazado'
          AND actualizada_en > now() - make_interval(days => $1)
        ORDER BY actualizada_en DESC LIMIT $2`,
      [dias, TOPE_LISTA_REVISION],
    );
    return { conversaciones: filas.rows.map((f) => f.id) };
  }

  @Post()
  @HttpCode(200)
  async revisar(@Body() cuerpo: unknown): Promise<RespuestaRevisionDatos> {
    const { conversacion, aplicar } = peticionRevision(cuerpo);
    const respuesta = (motivo: RespuestaRevisionDatos['motivo'], r?: ResultadoRevisionDatos): RespuestaRevisionDatos => ({
      conversacion,
      aplicado: aplicar && Boolean(r?.campos.length),
      motivo,
      campos: r?.campos ?? [],
      rechazados: r?.rechazados ?? [],
      llamadas: r?.llamadas ?? 0,
      tokens: r?.tokens ?? 0,
    });
    const fila = (
      await this.db.query<{ persona_tipo: string | null; persona_id: string | null; consentimiento: string }>(
        `SELECT persona_tipo, persona_id, consentimiento FROM conversaciones WHERE chatwoot_conversacion_id = $1`,
        [conversacion],
      )
    ).rows[0];
    if (!fila) return respuesta('sin_conversacion');
    if (fila.consentimiento === 'rechazado') return respuesta('revocacion');
    if (!fila.persona_id || (fila.persona_tipo !== 'lead' && fila.persona_tipo !== 'cliente')) return respuesta('sin_persona');
    const ahora = Date.now();
    let leidos;
    try {
      leidos = await this.chatwoot.leerMensajes(conversacion, { ultimoConocido: null, desdeMs: ahora - DIAS_REVISION_MAXIMO * 24 * 3_600_000, tope: LECTURA_REVISION, plazoMs: PLAZO_LECTURA_MS });
    } catch {
      throw new BadGatewayException('No se pudieron leer los mensajes de la conversación en Chatwoot.');
    }
    if (leidos === null) throw new ServiceUnavailableException('El agente no tiene el token de lectura de Chatwoot (CHATWOOT_TOKEN_LECTURA).');
    // La misma puerta que «Llenar con IA» (B1): con una revocación, la IA no lee la conversación.
    const rechazo = motivoParaRechazar(leidos, ahora);
    if (rechazo) return respuesta(rechazo);
    const mensajes = mensajesDelCliente(leidos, ahora).map((m) => m.texto);
    try {
      const r = await this.cerebro.revisarDatos({ conversacionId: conversacion, contexto: contextoMinimo(fila.persona_tipo, fila.persona_id), mensajes, aplicar });
      this.log.log(`Revisión de datos de la conversación ${conversacion} (${aplicar ? 'aplicada' : 'simulada'}): ${r.motivo ?? (r.campos.length ? r.campos.join(', ') : 'ningún campo')}; ${r.tokens} tokens.`);
      return respuesta(r.motivo, r);
    } catch (error) {
      this.log.warn(`Revisión de datos de la conversación ${conversacion}: el modelo o el CRM no respondieron (${String((error as Error)?.message ?? error).slice(0, 80)}).`);
      throw new BadGatewayException('El agente no pudo revisar esta conversación.');
    }
  }
}

/**
 * Lo que la revisión necesita del contexto: la persona del CRM. Lo demás (tono, costo, servicios) no se usa: el modelo
 * no le escribe a nadie. Pura.
 */
export function contextoMinimo(tipo: 'lead' | 'cliente', id: string): ContextoAgente {
  return {
    cuentaId: '',
    persona: { tipo, id, nombre: null, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 0, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

/** `{ dias }`: un entero de 1 a 60; sin él, 14. Pura. */
export function diasDeLaPeticion(cuerpo: unknown): number {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  if (c['dias'] === undefined || c['dias'] === null) return DIAS_REVISION_POR_DEFECTO;
  const d = Number(c['dias']);
  if (!Number.isInteger(d) || d < 1 || d > DIAS_REVISION_MAXIMO) throw new BadRequestException(`dias debe ser un entero de 1 a ${DIAS_REVISION_MAXIMO}.`);
  return d;
}

/** `{ conversacion, aplicar }`: la conversación (solo dígitos) y si se escribe (solo con `aplicar: true`). Pura. */
export function peticionRevision(cuerpo: unknown): { conversacion: string; aplicar: boolean } {
  const c = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
  const conversacion = typeof c['conversacion'] === 'string' || typeof c['conversacion'] === 'number' ? String(c['conversacion']).trim() : '';
  if (!/^[1-9]\d{0,9}$/.test(conversacion)) throw new BadRequestException('conversacion debe ser el número de la conversación de Chatwoot.');
  return { conversacion, aplicar: c['aplicar'] === true };
}
