import { Body, Controller, Get, Header, HttpCode, Inject, Injectable, Logger, Post, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { Publico } from '../../nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { ErrorAgenteNoDisponible, urlDelAgente } from '../prompt-agente/cliente-agente-prompt';
import { mirarConversacion, OPCIONES_PANEL_CHATWOOT, type Cabeceras, type OpcionesPanelChatwoot } from './panel-comun';

/** la respuesta de «La IA continúa» en una línea sin IA (fuera de `CRM_BANDEJAS_IA`). */
export const LINEA_SIN_IA = 'Línea atendida solo por asesoras: la IA no trabaja en esta línea.';

/** La ruta del agente (agente-ia/src/http/ia-continua.ts, `RUTA_IA_CONTINUA`). */
export const RUTA_IA_CONTINUA_AGENTE = '/interno/ia-continua';
const TIEMPO_MAXIMO_MS = 15_000;

/** Lo que responde el agente (agente-ia/src/turnos/ia-continua.ts, `RespuestaIaContinua`). */
export interface RespuestaIaContinua {
  conversacion: string;
  resultado: 'respondera' | 'sin_pendientes' | 'sin_texto' | 'ventana_cerrada' | 'en_curso' | 'ya_retomado' | 'repetido';
  mensaje: string;
}
const RESULTADOS: ReadonlySet<string> = new Set(['respondera', 'sin_pendientes', 'sin_texto', 'ventana_cerrada', 'en_curso', 'ya_retomado', 'repetido']);

/** Quién pulsó, según Chatwoot (comprobado aquí contra `/api/v1/profile`). */
export interface QuienPulsa {
  chatwootUsuarioId: number;
  nombre: string;
}

export const CLIENTE_IA_CONTINUA = Symbol('CLIENTE_IA_CONTINUA');
export interface ClienteIaContinua {
  continuar(conversacion: number, quien: QuienPulsa): Promise<RespuestaIaContinua>;
}

/**
 * `POST /interno/ia-continua` del agente, con el token de servicio (`AGENTE_TOKEN_SERVICIO`) y por la red interna
 * (`AGENTE_IA_URL`, por defecto `http://agente-ia:4100`; `urlDelAgente` rechaza cualquier otra). Sin redirecciones.
 */
@Injectable()
export class ClienteAgenteIaContinua implements ClienteIaContinua {
  entorno: Record<string, string | undefined> = process.env;

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async continuar(conversacion: number, quien: QuienPulsa): Promise<RespuestaIaContinua> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) throw new ErrorAgenteNoDisponible('La IA no está conectada al CRM.');
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) throw new ErrorAgenteNoDisponible(destino.error);
    let r: Response;
    try {
      r = await fetch(`${destino.url}${RUTA_IA_CONTINUA_AGENTE}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ conversacion: String(conversacion), quien }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
      });
    } catch {
      throw new ErrorAgenteNoDisponible('La IA no responde. Vuelve a intentarlo en un momento.');
    }
    const texto = await r.text().catch(() => '');
    let cuerpo: Record<string, unknown> = {};
    try {
      cuerpo = texto ? (JSON.parse(texto) as Record<string, unknown>) : {};
    } catch {
      cuerpo = {};
    }
    if (r.status === 401) throw new ErrorAgenteNoDisponible('La IA no reconoce la conexión del CRM.');
    if (r.status === 404) throw new ErrorAgenteNoDisponible('La IA instalada en el servidor no trae «La IA continúa»: hay que actualizarla.');
    if (!r.ok) throw new ErrorAgenteNoDisponible(String(cuerpo['message'] ?? 'La IA respondió con un error. Vuelve a intentarlo en un momento.').slice(0, 300));
    if (!RESULTADOS.has(String(cuerpo['resultado'])) || typeof cuerpo['mensaje'] !== 'string') throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    return { conversacion: String(conversacion), resultado: cuerpo['resultado'] as RespuestaIaContinua['resultado'], mensaje: String(cuerpo['mensaje']).slice(0, 400) };
  }
}

/**
 * «La IA continúa» (el «Que siga la IA» de una instalación real dentro de Chatwoot).
 *
 * Quién pulsa lo dice Chatwoot (`X-Cw-*` contra `/api/v1/profile`); que puede ver esa conversación, también
 * (`mirarConversacion`, con su propia sesión). Antes de pedírselo al agente, la línea tiene que tener la IA
 * encendida (el Agent Bot conectado a la bandeja, leído con el token del CRM): si no, la conversación quedaría en
 * `pending` sin nadie (el fallo de una instalación real que dio origen al interruptor general). Lo demás lo hace el agente
 * (`agente-ia/src/turnos/ia-continua.ts`) con sus reglas. La traza: la nota privada que deja el agente y, aquí, la
 * auditoría `ia_continua_desde_chatwoot` (usuario de Chatwoot, conversación, resultado) y una línea de log.
 */
@Injectable()
export class CasosIaContinua {
  private readonly registro = new Logger('IaContinua');
  private cuentaCrm: { id: string | null; hasta: number } | null = null;

  constructor(
    @Inject(OPCIONES_PANEL_CHATWOOT) private readonly opciones: OpcionesPanelChatwoot,
    @Inject(CLIENTE_IA_CONTINUA) private readonly agente: ClienteIaContinua,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  get activo(): boolean {
    return this.opciones.iaContinua;
  }

  async continuar(cabeceras: Cabeceras, cuerpo: unknown): Promise<RespuestaIaContinua> {
    if (!this.opciones.iaContinua) throw new ErrorNoEncontrado();
    const datos = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, datos['conversacion']);
    await this.exigirBot(Number(mirada.datos['inbox_id']));
    const quien = { chatwootUsuarioId: mirada.persona.id, nombre: mirada.persona.nombre };
    let hecho: RespuestaIaContinua;
    try {
      hecho = await this.agente.continuar(mirada.conversacion, quien);
    } catch (e) {
      this.registro.warn(`«La IA continúa» en ${mirada.conversacion} por el usuario ${quien.chatwootUsuarioId} de Chatwoot falló: ${(e as Error).message}`);
      throw e;
    }
    this.registro.log(`«La IA continúa» en ${mirada.conversacion} por el usuario ${quien.chatwootUsuarioId} de Chatwoot: ${hecho.resultado}`);
    await this.auditar(mirada.conversacion, quien.chatwootUsuarioId, hecho.resultado);
    return hecho;
  }

  /**
   * 409 si la línea no tiene IA (`CRM_BANDEJAS_IA`: las demás y las de QR las atienden solo asesoras, sin preguntar a
   * Chatwoot) o si la bandeja no tiene el Agent Bot (la IA apagada en toda la línea); 502 si Chatwoot no contesta.
   */
  private async exigirBot(bandeja: number): Promise<void> {
    const cuenta = this.opciones.cuenta!;
    if (!Number.isSafeInteger(bandeja) || bandeja <= 0) throw new ErrorChatwootNoDisponible('Chatwoot no dijo de qué línea es la conversación. Vuelve a intentarlo en un momento.');
    if (this.opciones.bandejasIa && !this.opciones.bandejasIa.has(bandeja)) throw new ErrorConflicto(LINEA_SIN_IA);
    let r: Response;
    try {
      r = await fetch(`${cuenta.baseUrl}/api/v1/accounts/${cuenta.accountId}/inboxes/${bandeja}/agent_bot`, {
        headers: { 'api-access-token': cuenta.token, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      throw new ErrorChatwootNoDisponible('No pudimos consultar Chatwoot. Vuelve a intentarlo en un momento.');
    }
    if (!r.ok) throw new ErrorChatwootNoDisponible(`Chatwoot respondió ${r.status} al consultar la IA de la línea.`);
    const j = (await r.json().catch(() => ({}))) as { agent_bot?: { id?: unknown } | null };
    if (!j.agent_bot || !j.agent_bot.id) throw new ErrorConflicto('La IA está apagada en toda esta línea (interruptor «IA de WhatsApp»): enciéndela antes.');
  }

  /** La auditoría del CRM. Si falla, lo hecho se queda (el agente ya dejó su nota) y queda en el log. */
  private async auditar(conversacion: number, chatwootUsuarioId: number, resultado: string): Promise<void> {
    try {
      const ahora = Date.now();
      if (!this.cuentaCrm || this.cuentaCrm.hasta <= ahora) {
        const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
        this.cuentaCrm = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
      }
      await this.auditor.registrar({
        cuentaId: this.cuentaCrm.id,
        actorId: null,
        accion: 'ia_continua_desde_chatwoot',
        recurso: 'conversacion_chatwoot',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: { chatwootConversacionId: conversacion, chatwootUsuarioId, resultado },
      });
    } catch (e) {
      this.registro.error(`No se pudo auditar «La IA continúa» en ${conversacion} (usuario ${chatwootUsuarioId} de Chatwoot, ${resultado}): ${(e as Error).message}`);
    }
  }
}

interface PeticionConCabeceras {
  headers: Cabeceras;
}

/**
 * `GET  /api/chatwoot-botones/ia-continua` → `{activo}` (el script pone el botón solo si está encendido).
 * `POST /api/chatwoot-botones/ia-continua` `{conversacion}` → lo que hizo el agente.
 * `@Publico()`: la sesión es la de Chatwoot y se comprueba en el caso.
 */
@Controller('chatwoot-botones/ia-continua')
export class ControladorIaContinua {
  constructor(@Inject(CasosIaContinua) private readonly casos: CasosIaContinua) {}

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  estado(): { activo: boolean } {
    return { activo: this.casos.activo };
  }

  @Post()
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  continuar(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<RespuestaIaContinua> {
    return this.casos.continuar(peticion.headers, cuerpo);
  }
}
