/**
 * «Tomar el control» y «asignar a quien abre» en Chatwoot, con una sola regla: **una conversación que ya tiene asesora no
 * se le quita a nadie sin que una persona lo decida**.
 *
 *   POST /api/chatwoot-botones/tomar  {conversacion, modo}  → {estado, quien?}
 *
 * Lo llama el script del panel de Chatwoot (`frontend-crm/public/chatwoot/botones-ia.js`, sección 8) con la sesión de
 * Chatwoot de quien pulsa (cabeceras `X-Cw-*`, comprobadas contra Chatwoot; Chatwoot le tiene que dejar ver esa
 * conversación con su propia sesión, `mirarConversacion`).
 *
 * Modos:
 *  - `tomar`: el botón «Tomar el control». Asigna a quien pulsa, sea asesora o administrador, y la deja abierta (así sale
 *    en «Mías» y la IA calla). Quien toma, queda a cargo.
 *  - `abrir`: abrir una conversación abierta sin asesora. Solo una asesora (rol `agent`) se la queda; un administrador
 *    que abre para mirar no queda asignado. Una conversación con la IA (`pending`) no se toca.
 *
 * Dos a la vez: las tomas de una misma conversación van en fila dentro del CRM ({@link FilaPorConversacion}) y cada una
 * vuelve a leer la conversación en Chatwoot justo antes de decidir. La primera la toma; la segunda la encuentra con
 * asesora y recibe `ocupada` con el nombre de quien la tiene (el script se lo dice). El CRM corre en un solo proceso;
 * con varios, la fila tendría que pasar a la base.
 *
 * Pasar una conversación de una asesora a otra sigue siendo una decisión de una persona: «Asignado a» en el panel de la
 * conversación de Chatwoot. Este endpoint nunca reasigna.
 */
import { Body, Controller, Header, HttpCode, Inject, Logger, Post, Req } from '@nestjs/common';
import { Publico } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from './controlador-botones-ia';
import type { CuentaChatwoot } from './interruptores';
import { mirarComoServicio, mirarConversacion, type Cabeceras } from './panel-comun';
import type { PersonaDeChatwoot } from './sesion-chatwoot';

export type ModoToma = 'tomar' | 'abrir';

export interface ResultadoToma {
  /** `tomada`: ahora es de quien pulsó. `tuya`: ya lo era. `ocupada`: la tiene otra persona. `no_aplica`: no se tocó. */
  estado: 'tomada' | 'tuya' | 'ocupada' | 'no_aplica';
  /** Con `ocupada`: el nombre de quien la tiene. */
  quien?: string;
}

/** Lo que importa de `conversations#show` de Chatwoot v4.17.1 para decidir. */
export interface ConversacionParaTomar {
  status?: unknown;
  meta?: { assignee?: { id?: unknown; available_name?: unknown; name?: unknown } | null; assignee_type?: unknown } | null;
}

/** La persona del equipo asignada (no el Agent Bot), o null. Pura. */
export function asesoraDe(c: ConversacionParaTomar): { id: number; nombre: string } | null {
  const a = c.meta?.assignee;
  if (!a || c.meta?.assignee_type === 'AgentBot') return null;
  const id = Number(a.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const nombre = String(a.available_name || a.name || 'otra persona del equipo');
  return { id, nombre };
}

/** Qué hacer: la regla de arriba, sin red. Pura. */
export function decidirToma(
  c: ConversacionParaTomar,
  persona: Pick<PersonaDeChatwoot, 'id' | 'rol'>,
  modo: ModoToma,
): { resultado: ResultadoToma; abrir: boolean; asignar: boolean } {
  const nada = (resultado: ResultadoToma) => ({ resultado, abrir: false, asignar: false });
  const abierta = c.status === 'open';
  const actual = asesoraDe(c);
  if (actual && actual.id !== persona.id) return nada({ estado: 'ocupada', quien: actual.nombre });
  if (actual) return { resultado: { estado: 'tuya' }, abrir: modo === 'tomar' && !abierta, asignar: false };
  if (modo === 'abrir') {
    if (persona.rol !== 'agent' || !abierta) return nada({ estado: 'no_aplica' });
    return { resultado: { estado: 'tomada' }, abrir: false, asignar: true };
  }
  return { resultado: { estado: 'tomada' }, abrir: !abierta, asignar: true };
}

/** Lee el modo del cuerpo; por defecto `tomar`. */
export function leerModo(valor: unknown): ModoToma {
  if (valor === undefined || valor === null || valor === 'tomar') return 'tomar';
  if (valor === 'abrir') return 'abrir';
  throw new ErrorValidacion('Modo no válido.', [{ campo: 'modo', mensaje: 'tomar o abrir.' }]);
}

/** Los trabajos de una misma clave, uno detrás de otro (los de claves distintas, a la vez). */
export class FilaPorConversacion {
  private readonly colas = new Map<number, Promise<unknown>>();

  con<T>(clave: number, trabajo: () => Promise<T>): Promise<T> {
    const antes = this.colas.get(clave) ?? Promise.resolve();
    const este = antes.then(trabajo, trabajo);
    const cola = este.then(
      () => undefined,
      () => undefined,
    );
    this.colas.set(clave, cola);
    void cola.then(() => {
      if (this.colas.get(clave) === cola) this.colas.delete(clave);
    });
    return este;
  }
}

/** Lo que se escribe en Chatwoot, con el token de administración del CRM. Inyectable para las pruebas. */
export interface EscrituraChatwoot {
  abrir(cuenta: CuentaChatwoot, conversacion: number): Promise<void>;
  asignar(cuenta: CuentaChatwoot, conversacion: number, usuario: number): Promise<void>;
}

async function llamar(cuenta: CuentaChatwoot, ruta: string, cuerpo: unknown): Promise<void> {
  const r = await fetch(`${cuenta.baseUrl}/api/v1/accounts/${encodeURIComponent(cuenta.accountId)}${ruta}`, {
    method: 'POST',
    headers: { 'api-access-token': cuenta.token, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(cuerpo),
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (!r.ok) throw new ErrorChatwootNoDisponible(`Chatwoot respondió ${r.status}.`);
}

export const ESCRITURA_CHATWOOT: EscrituraChatwoot = {
  // Con el token del CRM (un administrador), `handle_human_open` no se la asigna a nadie: la asignación va después.
  abrir: (cuenta, conversacion) => llamar(cuenta, `/conversations/${conversacion}/toggle_status`, { status: 'open' }),
  asignar: (cuenta, conversacion, usuario) => llamar(cuenta, `/conversations/${conversacion}/assignments`, { assignee_id: usuario }),
};

/** Las conversaciones tomadas con el botón o al abrir (en este proceso): el reparto automático del CRM no las mueve. */
const tomadas = new Map<number, number>();
const TOMADA_MS = 7 * 24 * 60 * 60 * 1000;

export function marcarTomada(conversacion: number, ahora = Date.now()): void {
  tomadas.set(conversacion, ahora);
  if (tomadas.size > 5000) for (const [id, en] of tomadas) if (en + TOMADA_MS <= ahora) tomadas.delete(id);
}

export function fueTomada(conversacion: number, ahora = Date.now()): boolean {
  const en = tomadas.get(conversacion);
  return en !== undefined && en + TOMADA_MS > ahora;
}

/** Solo para pruebas. */
export function olvidarTomadas(): void {
  tomadas.clear();
}

interface PeticionConCabeceras {
  headers: Cabeceras;
}

@Controller('chatwoot-botones/tomar')
export class ControladorTomarConversacion {
  private readonly registro = new Logger('TomarConversacion');
  private readonly fila = new FilaPorConversacion();
  /** Lo que escribe en Chatwoot (las pruebas lo cambian). */
  escritura: EscrituraChatwoot = ESCRITURA_CHATWOOT;

  constructor(@Inject(OPCIONES_BOTONES_IA) private readonly opciones: Pick<OpcionesBotonesIa, 'cuenta'>) {}

  @Post()
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async tomar(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<ResultadoToma> {
    const datos = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
    const modo = leerModo(datos['modo']);
    // Primero, que la sesión valga y que Chatwoot le deje ver esa conversación a quien pulsa.
    const mirada = await mirarConversacion(this.opciones.cuenta, peticion.headers, datos['conversacion']);
    const cuenta = this.opciones.cuenta!;
    return this.fila.con(mirada.conversacion, async () => {
      // Dentro de la fila, lo de ahora (no lo que se leyó antes de esperar el turno).
      const fresca = await mirarComoServicio(cuenta, mirada.conversacion);
      const { resultado, abrir, asignar } = decidirToma(fresca.datos as ConversacionParaTomar, mirada.persona, modo);
      if (abrir) await this.escritura.abrir(cuenta, mirada.conversacion);
      if (asignar) await this.escritura.asignar(cuenta, mirada.conversacion, mirada.persona.id);
      if (resultado.estado === 'tomada' || resultado.estado === 'tuya') marcarTomada(mirada.conversacion);
      if (resultado.estado !== 'no_aplica') {
        this.registro.log(`Conversación ${mirada.conversacion} (${modo}) por el usuario ${mirada.persona.id} de Chatwoot: ${resultado.estado}`);
      }
      return resultado;
    });
  }
}
