import { Body, Controller, Get, Header, HttpCode, Inject, Logger, Optional, Param, Post, Req } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { Publico } from '../../nucleo/decoradores';
import { ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { cambiarLineaExclusiva, estadoDeLinea, type CuentaChatwoot, type EstadoDeLinea, type InterruptorDeLinea } from './interruptores';
import { atajosDeLaBandeja, type AtajoBandeja } from './atajos-bandeja';
import { CasosBandeja, type BandejaParaChatwoot } from '../bandeja-asesoras/casos-bandeja';
import { ajustesPorDefecto, modoCarpetas } from '../bandeja-asesoras/catalogo-vistas';
import { medirLineas, type Lineas } from './lineas';
import { RegistroAccesos, auditarDesdeChatwoot } from '../trazabilidad/registro-accesos';
import { quienEnChatwoot, sesionDeCabeceras, type PersonaDeChatwoot } from './sesion-chatwoot';
import { ConteosAtajos, leerPedidoConteos, llamarConSesion, type Conteo } from './conteos-atajos';

/** Lo que necesita el interruptor general: la cuenta de Chatwoot del CRM y las líneas. */
export interface OpcionesBotonesIa {
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. */
  cuenta: CuentaChatwoot | null;
  /** De `CRM_INTERRUPTORES_IA`; vacía = sin interruptor general (apagado).: solo bandejas de `bandejasIa`. */
  lineas: InterruptorDeLinea[];
  /**
   * las bandejas con IA (`CRM_BANDEJAS_IA`, `bandejas-ia.ts`); `null` o ausente: sin configurar,
   * no se restringe nada. Las pestañas de Chatwoot la leen en `GET /interruptores` para saber en qué línea no trabaja la IA.
   */
  bandejasIa?: string[] | null;
  /** Req. 05: cuánto vale la medida de las líneas; por defecto CACHE_LINEAS_MS (las pruebas usan 0). */
  cacheLineasMs?: number;
}

export const OPCIONES_BOTONES_IA = Symbol('OPCIONES_BOTONES_IA');

interface PeticionConCabeceras {
  headers: Record<string, string | string[] | undefined>;
}

const ADMINISTRADOR = 'administrator';

/**
 * Req. 05: lo medido de las líneas vale 30 s para todos. Cada medida son unas 3 llamadas a Chatwoot por bandeja; con la
 * caché, varias pestañas abiertas no multiplican la carga. Se tira al cambiar un interruptor.
 */
export const CACHE_LINEAS_MS = 30_000;

/**
 * las rutas del apagado general que llama el script de Chatwoot
 * (`frontend-crm/public/chatwoot/botones-ia.js`). Portado de abogados
 * (`panel-incrustado/src/extensiones/rutas.ts`).
 *
 * GET /api/chatwoot-botones/interruptores el estado de la IA de cada línea, si puede cambiarlo y
 *                                                      las bandejas con IA (`bandejasIa`, de CRM_BANDEJAS_IA; null = sin configurar)
 * y los atajos de la bandeja (`atajos`, `atajos-bandeja.ts`);
 * los que eligió el negocio en el CRM, con sus
 *                                                      condiciones, y `bandeja` (orden al entrar, ficha abierta y
 *                                                      `CRM_BANDEJA_CARPETAS`)
 *   POST /api/chatwoot-botones/interruptores/:bandeja  {encendido} — solo administradores de Chatwoot
 * GET /api/chatwoot-botones/lineas req. 05: cada línea con interruptor (solo
 *                                                      las de IA) con su identificación, estado de conexión, agente de
 *                                                      IA e interruptor (`lineas.ts`); solo lectura, sin datos de clientes
 *
 * `@Publico()` porque quien llama no tiene sesión en el CRM: la tiene en Chatwoot. Se identifica con
 * las cabeceras de su sesión (`sesion-chatwoot.ts`) y se comprueba contra Chatwoot antes de hacer
 * nada; sin sesión válida de la cuenta, 401. El rol sale de Chatwoot, nunca del navegador. Lo que se
 * escribe en Chatwoot va con CHATWOOT_TOKEN, el token de administración que ya tiene el CRM. CORS
 * solo para `CRM_CHATWOOT_ORIGEN`, sin cookies (`cors.ts`). El botón por chat no pasa por aquí: va
 * directo a Chatwoot con la sesión de quien pulsa.
 */
@Controller('chatwoot-botones')
export class ControladorBotonesIa {
  private readonly registro = new Logger('BotonesIa');

  /** Req. 05: la última medida de las líneas y cuándo vence (CACHE_LINEAS_MS). */
  private cacheLineas: { vence: number; datos: Promise<Lineas> } | null = null;

  constructor(
    @Inject(OPCIONES_BOTONES_IA) private readonly opciones: OpcionesBotonesIa,
    // el cambio de una línea queda en la auditoría del CRM con quién (persona de Chatwoot), su IP,
    // su navegador y su dispositivo (`nucleo/traza.ts`). Opcionales: sin ellos (pruebas del interruptor) solo el log.
    @Optional() @Inject(Auditor) private readonly auditor?: Auditor,
    @Optional() @Inject(RegistroAccesos) private readonly accesos?: RegistroAccesos,
    // las listas de la bandeja que eligió el negocio en el CRM. Sin él (pruebas), lo propuesto.
    @Optional() @Inject(CasosBandeja) private readonly bandeja?: Pick<CasosBandeja, 'paraChatwoot'> | null,
  ) {}

  /** lo que eligió el negocio; si la base falla, lo propuesto (la bandeja nunca se queda sin listas por eso). */
  private async listasDeLaBandeja(): Promise<{ atajos: AtajoBandeja[]; bandeja: BandejaParaChatwoot }> {
    const propuesto = () => {
      const a = ajustesPorDefecto();
      return { atajos: atajosDeLaBandeja(), bandeja: { orden: a.orden, fichaAbierta: a.fichaAbierta, carpetas: modoCarpetas() } };
    };
    if (!this.bandeja) return propuesto();
    try {
      return await this.bandeja.paraChatwoot();
    } catch (e) {
      this.registro.warn(`no se pudieron leer las listas de la bandeja (${(e as Error).message}): van las propuestas`);
      return propuesto();
    }
  }

  private auditar(accion: string, despues: Record<string, unknown>): Promise<void> {
    return auditarDesdeChatwoot(this.auditor, this.accesos, { accion, recurso: 'linea_whatsapp', despues }, this.registro);
  }

  private cuenta(): CuentaChatwoot {
    if (!this.opciones.cuenta) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
    return this.opciones.cuenta;
  }

  /** La persona de Chatwoot que llama; 401 si la sesión no vale para esta cuenta, 502 si Chatwoot no contesta. */
  private async identificar(peticion: PeticionConCabeceras): Promise<PersonaDeChatwoot> {
    const cuenta = this.cuenta();
    let persona: PersonaDeChatwoot | null;
    try {
      persona = await quienEnChatwoot(cuenta.baseUrl, cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    return persona;
  }

  /** los números de los atajos, con caché corta y tope de peticiones a Chatwoot (`conteos-atajos.ts`). */
  private readonly conteos = new ConteosAtajos();

  /**
   * todos los números de los atajos de la bandeja en UNA llamada (antes, 12 a 23 del navegador a
   * Chatwoot por cada cambio de bandeja). Con la sesión de quien pregunta: Chatwoot solo cuenta lo que ella puede ver.
   */
  @Post('conteos-atajos')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async conteosAtajos(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<{ conteos: Record<string, Conteo> }> {
    const persona = await this.identificar(peticion);
    const pedido = leerPedidoConteos(cuerpo);
    if (!pedido) throw new ErrorValidacion('No se pudieron leer los atajos que hay que contar.', [{ campo: 'atajos', mensaje: 'Forma no válida.' }]);
    const cuenta = this.cuenta();
    const llamar = llamarConSesion(cuenta.baseUrl, cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    return { conteos: await this.conteos.contar(llamar, persona.id, pedido) };
  }

  @Get('interruptores')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async estado(
    @Req() peticion: PeticionConCabeceras,
  ): Promise<{ puedeCambiar: boolean; lineas: EstadoDeLinea[]; bandejasIa: string[] | null; atajos: AtajoBandeja[]; bandeja: BandejaParaChatwoot }> {
    const persona = await this.identificar(peticion);
    const cuenta = this.cuenta();
    const listas = await this.listasDeLaBandeja();
    try {
      const lineas = await Promise.all(this.opciones.lineas.map((l) => estadoDeLinea(cuenta, l)));
      return { puedeCambiar: persona.rol === ADMINISTRADOR, lineas, bandejasIa: this.opciones.bandejasIa ?? null, ...listas };
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos leer el estado en Chatwoot: ${(e as Error).message}`);
    }
  }

  /**
   * Req. 05 del negocio: las líneas con su identificación, conexión, agente de IA e interruptor. Lo ve cualquier persona
   * con sesión de la cuenta (como el estado de los interruptores); cambiar sigue siendo solo de administradores.
   * solo las líneas con interruptor, que son las de IA (el menú enseña solo la línea con IA).
   */
  @Get('lineas')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async lineas(@Req() peticion: PeticionConCabeceras): Promise<Lineas & { puedeCambiar: boolean }> {
    const persona = await this.identificar(peticion);
    const cuenta = this.cuenta();
    const ahora = Date.now();
    if (!this.cacheLineas || this.cacheLineas.vence <= ahora) {
      // Una sola medida a la vez para todas las peticiones de esos segundos (la promesa se comparte).
      const datos = medirLineas(cuenta, this.opciones.lineas);
      this.cacheLineas = { vence: ahora + (this.opciones.cacheLineasMs ?? CACHE_LINEAS_MS), datos };
      // Una medida que falla no se queda en la caché: la siguiente petición vuelve a medir.
      datos.catch(() => {
        if (this.cacheLineas?.datos === datos) this.cacheLineas = null;
      });
    }
    try {
      return { puedeCambiar: persona.rol === ADMINISTRADOR, ...(await this.cacheLineas.datos) };
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos leer las líneas en Chatwoot: ${(e as Error).message}`);
    }
  }

  @Post('interruptores/:bandeja')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cambiar(
    @Req() peticion: PeticionConCabeceras,
    @Param('bandeja') bandeja: string,
    @Body() cuerpo: unknown,
  ): Promise<EstadoDeLinea & { abiertas: number }> {
    const persona = await this.identificar(peticion);
    const pedido = cuerpo && typeof cuerpo === 'object' ? (cuerpo as { encendido?: unknown }).encendido : undefined;
    const quienAudita = { chatwootUsuarioId: persona.id, chatwootNombre: persona.nombre, chatwootRol: persona.rol };
    if (persona.rol !== ADMINISTRADOR) {
      await this.auditar('ia_linea_denegada', { bandeja: String(bandeja), encendidoPedido: typeof pedido === 'boolean' ? pedido : null, ...quienAudita });
      throw new ErrorProhibido('Solo un administrador de Chatwoot puede encender o apagar la IA de una línea.');
    }
    const linea = this.opciones.lineas.find((l) => l.bandeja === String(bandeja));
    if (!linea) throw new ErrorNoEncontrado('Esa línea no tiene interruptor de la IA.');
    const encender = pedido;
    if (typeof encender !== 'boolean') throw new ErrorValidacion('Falta «encendido» (true o false).', [{ campo: 'encendido', mensaje: 'true o false' }]);
    const quien = `${persona.nombre} (usuario ${persona.id} de Chatwoot)`;
    // el estado de antes, medido (si Chatwoot no contesta, queda sin saber; el cambio sigue).
    const antes = await estadoDeLinea(this.cuenta(), linea).then((e) => e.encendido, () => null);
    // Req. 05: lo que se enseñe después tiene que ser lo medido tras el cambio (antes y al terminar: una lectura que
    // llegue a medio cambio no se queda).
    this.cacheLineas = null;
    try {
      // una sola línea con la IA a la vez (la misma regla que «Conexiones» del CRM).
      const hecho = await cambiarLineaExclusiva(this.cuenta(), this.opciones.lineas, linea, encender);
      this.registro.log(
        `IA de ${linea.nombre} (bandeja ${linea.bandeja}) ${encender ? 'ENCENDIDA' : 'APAGADA'} por ${quien}` +
          (encender ? '' : ` · ${hecho.abiertas} conversaciones pasaron de pendientes a abiertas${linea.equipo ? ` (equipo ${linea.equipo})` : ''}`),
      );
      await this.auditar(encender ? 'ia_linea_encendida' : 'ia_linea_apagada', {
        bandeja: linea.bandeja,
        linea: linea.nombre,
        encendidoAntes: antes,
        encendidoDespues: hecho.encendido,
        apagadasPorExclusiva: hecho.apagadas,
        conversacionesAbiertas: hecho.abiertas,
        equipo: linea.equipo ?? null,
        ...quienAudita,
      });
      return hecho;
    } catch (e) {
      const msg = (e as Error).message;
      this.registro.error(`no se pudo ${encender ? 'encender' : 'apagar'} la IA de ${linea.nombre} (por ${quien}): ${msg}`);
      await this.auditar('ia_linea_fallida', { bandeja: linea.bandeja, linea: linea.nombre, encendidoPedido: encender, encendidoAntes: antes, error: msg.slice(0, 200), ...quienAudita });
      throw new ErrorChatwootNoDisponible(`No se pudo ${encender ? 'encender' : 'apagar'}: ${msg}`);
    } finally {
      this.cacheLineas = null;
    }
  }
}
