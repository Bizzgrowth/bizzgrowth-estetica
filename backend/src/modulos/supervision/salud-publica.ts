import { Inject, Injectable } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import {
  sondaAgente,
  sondaBase,
  sondaChatwoot,
  TIEMPO_SONDA_MS,
  type DependenciasSondas,
  type EstadoIntegracion,
  type FetchSonda,
} from './sondas-integraciones';

/**
 * La salud PÚBLICA de la plataforma, la que mira el monitor
 * externo de disponibilidad (UptimeRobot) cada 5 minutos desde fuera del servidor.
 *
 * `GET /api/salud/publica`, sin sesión. Responde 200 si la API del CRM, su base de datos, Chatwoot y el agente de IA
 * responden; 503 si alguno falla. Son los servicios que mide el 99,9 % mensual.
 *
 * Lo que dice: solo `estado` y el estado de cada servicio (`ok`, `error` o `sin_configurar`), y la hora de la
 * comprobación. Nunca un detalle, una URL, un token, un tiempo ni un dato de nadie.
 *
 * Las sondas son las MISMAS del semáforo de Dirección (`sondas-integraciones.ts`: `sondaBase`, `sondaChatwoot`,
 * `sondaAgente`): una sola lógica para decir si un servicio está arriba. Lo único propio es la caché: una comprobación
 * vale {@link CACHE_SALUD_PUBLICA_MS}, así que por mucho que se llame (además del límite global por IP de la API, 100
 * por minuto) Chatwoot y el agente reciben como mucho una pregunta cada 30 s desde aquí.
 */

/** Cuánto vale una comprobación pública. */
export const CACHE_SALUD_PUBLICA_MS = 30_000;

export type EstadoServicioPublico = Extract<EstadoIntegracion, 'ok' | 'error' | 'sin_configurar'>;

export interface SaludPublica {
  estado: 'ok' | 'caido';
  servicios: { api: 'ok'; base: EstadoServicioPublico; chatwoot: EstadoServicioPublico; agente: EstadoServicioPublico };
  comprobadoEn: string;
}

/** Lo que va afuera: lo que no sea `ok` ni `sin_configurar` cuenta como `error`. Pura. */
function publico(estado: EstadoIntegracion): EstadoServicioPublico {
  return estado === 'ok' || estado === 'sin_configurar' ? estado : 'error';
}

/**
 * Junta las tres sondas en la respuesta pública. `sin_configurar` no tumba la salud (un entorno sin Chatwoot o sin
 * agente, como el de desarrollo, no está «caído»); en producción los tres están configurados. Pura.
 */
export function resumirSaludPublica(base: EstadoIntegracion, chatwoot: EstadoIntegracion, agente: EstadoIntegracion, ahora: Date): SaludPublica {
  const servicios = { api: 'ok' as const, base: publico(base), chatwoot: publico(chatwoot), agente: publico(agente) };
  const caido = [servicios.base, servicios.chatwoot, servicios.agente].includes('error');
  return { estado: caido ? 'caido' : 'ok', servicios, comprobadoEn: ahora.toISOString() };
}

@Injectable()
export class CasosSaludPublica {
  /** El entorno de las sondas (`AGENTE_IA_URL`, `CHATWOOT_TOKEN_LECTURA`). Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** `fetch` de las sondas. Solo las pruebas lo cambian. */
  fetchSonda: FetchSonda = (url, init) => fetch(url, init);
  tiempoSondaMs = TIEMPO_SONDA_MS;
  cacheMs = CACHE_SALUD_PUBLICA_MS;
  private ultima: { hasta: number; promesa: Promise<SaludPublica> } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'chatwoot' | 'agenteTokenServicio'>,
  ) {}

  /** La última comprobación si sigue valiendo (o la que está en curso); si no, una nueva. */
  comprobar(ahora: number = Date.now()): Promise<SaludPublica> {
    if (this.ultima && this.ultima.hasta > ahora) return this.ultima.promesa;
    const promesa = this.sondear();
    this.ultima = { hasta: ahora + this.cacheMs, promesa };
    promesa.catch(() => {
      if (this.ultima?.promesa === promesa) this.ultima = null;
    });
    return promesa;
  }

  private async sondear(): Promise<SaludPublica> {
    const dep: DependenciasSondas = {
      entorno: this.entorno,
      configuracion: this.configuracion,
      consultarBase: () => this.db.query('SELECT 1'),
      fetch: this.fetchSonda,
      tiempoMs: this.tiempoSondaMs,
    };
    const [base, chatwoot, agente] = await Promise.all([sondaBase(dep), sondaChatwoot(dep), sondaAgente(dep)]);
    return resumirSaludPublica(base.estado, chatwoot.estado, agente.estado, new Date());
  }
}
