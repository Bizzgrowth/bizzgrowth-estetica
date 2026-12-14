/**
 * TRAZABILIDAD: las rutas.
 *
 *   GET  /api/accesos                              la pestaña «Accesos» de Auditoría (`auditoria:accesos`)
 *   POST /api/chatwoot-botones/traza/panel         el script de Chatwoot (`cargador.js`) avisa que se abrió el panel
 *   POST /api/chatwoot-botones/traza/ia-chat       el script avisa que cambió «IA en este chat» {conversacion, encendida, retoma?}
 *
 * Las dos de Chatwoot son `@Publico()`: quien llama tiene sesión en Chatwoot, no en el CRM. Se comprueba contra Chatwoot
 * (`quienEnChatwoot`, `mirarConversacion`) antes de escribir nada; sin sesión válida de la cuenta, 401 y nada se
 * guarda. La IP la ve el CRM al recibir la llamada; el navegador, su user-agent; la marca, `X-Dispositivo`.
 *
 * «IA en este chat» lo hace el script directo contra Chatwoot (etiqueta `ia-apagada` y nota privada a nombre de quien
 * pulsa). El CRM no lo ve pasar: este aviso lo manda el script DESPUÉS y el CRM lo coteja con Chatwoot (la conversación
 * leída con la sesión de esa persona: ¿tiene o no la etiqueta?). Queda en la auditoría con `estado: 'coincide'` o
 * `'no_coincide'`; la prueba de lo que pasó en Chatwoot sigue siendo su nota privada.
 */
import { Body, Controller, Get, Header, HttpCode, Inject, Logger, Optional, Post, Query, Req } from '@nestjs/common';
import { PERMISO_ACCESOS } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico, SinCuenta } from '../../nucleo/decoradores';
import { ErrorNoAutenticado, ErrorValidacion } from '../../nucleo/errores-http';
import { trazaActual } from '../../nucleo/traza';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import type { CuentaChatwoot } from '../chatwoot-botones/interruptores';
import { mirarConversacion, type Cabeceras } from '../chatwoot-botones/panel-comun';
import { quienEnChatwoot, sesionDeCabeceras, type PersonaDeChatwoot } from '../chatwoot-botones/sesion-chatwoot';
import { CasosAccesos } from './casos-accesos';
import { RegistroAccesos, auditarDesdeChatwoot } from './registro-accesos';

/** Una apertura del panel igual (persona, dispositivo, IP y sesión) dentro de esta ventana no se vuelve a guardar. */
export const VENTANA_PANEL_MS = 10 * 60_000;

@Controller('accesos')
export class ControladorAccesos {
  constructor(@Inject(CasosAccesos) private readonly casos: CasosAccesos) {}

  /** Filtros (todos opcionales): desde, hasta (AAAA-MM-DD, zona del negocio), tipo, persona, ip, evento, origen. Como mucho 300 filas. */
  @Get()
  @SinCuenta()
  @Permiso(PERMISO_ACCESOS)
  listar(@Req() peticion: { contexto: Contexto }, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(peticion.contexto, consulta);
  }
}

interface PeticionChatwoot {
  headers: Cabeceras;
}

@Controller('chatwoot-botones/traza')
export class ControladorTrazaChatwoot {
  private readonly log = new Logger('TrazaChatwoot');
  private readonly cuenta: CuentaChatwoot | null;

  constructor(
    @Inject(RegistroAccesos) private readonly accesos: RegistroAccesos,
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Optional() @Inject(Auditor) private readonly auditor?: Auditor,
    @Optional() @Inject(Configuracion) configuracion?: Configuracion,
  ) {
    const c = configuracion?.chatwoot;
    this.cuenta = c ? { baseUrl: c.url, accountId: c.cuentaId, token: c.token } : null;
  }

  private async persona(peticion: PeticionChatwoot): Promise<PersonaDeChatwoot> {
    if (!this.cuenta) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
    let persona: PersonaDeChatwoot | null;
    try {
      persona = await quienEnChatwoot(this.cuenta.baseUrl, this.cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    return persona;
  }

  /** «Se abrió el panel de Chatwoot»: quién (verificado), desde qué IP, navegador y dispositivo. */
  @Post('panel')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async panel(@Req() peticion: PeticionChatwoot): Promise<{ registrado: boolean }> {
    const persona = await this.persona(peticion);
    const t = trazaActual();
    const repetida = await this.db.query(
      `SELECT 1 FROM accesos
        WHERE origen = 'chatwoot' AND evento = 'panel_abierto' AND chatwoot_usuario_id = $1
          AND ip IS NOT DISTINCT FROM $2 AND dispositivo IS NOT DISTINCT FROM $3 AND sesion_ref IS NOT DISTINCT FROM $4
          AND ocurrido_en > now() - ($5::int * interval '1 millisecond')
        LIMIT 1`,
      [persona.id, t?.ip ?? null, t?.dispositivo ?? null, t?.chatwoot?.sesionRef ?? null, VENTANA_PANEL_MS],
    );
    if ((repetida.rowCount ?? 0) > 0) return { registrado: false };
    await this.accesos.registrar({ origen: 'chatwoot', evento: 'panel_abierto', chatwoot: persona });
    return { registrado: true };
  }

  /** «IA en este chat» cambió (lo hizo el script en Chatwoot): a la auditoría, cotejado con Chatwoot. */
  @Post('ia-chat')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async iaChat(@Req() peticion: PeticionChatwoot, @Body() cuerpo: unknown): Promise<{ registrado: true; estado: 'coincide' | 'no_coincide' }> {
    const datos = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>) : {};
    if (typeof datos.encendida !== 'boolean') throw new ErrorValidacion('Falta «encendida» (true o false).', [{ campo: 'encendida', mensaje: 'true o false' }]);
    const mirada = await mirarConversacion(this.cuenta, peticion.headers, datos.conversacion);
    const etiquetas = Array.isArray(mirada.datos['labels']) ? (mirada.datos['labels'] as unknown[]).map(String) : [];
    const apagadaEnChatwoot = etiquetas.includes('ia-apagada');
    const estado = apagadaEnChatwoot === !datos.encendida ? 'coincide' : 'no_coincide';
    await auditarDesdeChatwoot(
      this.auditor,
      this.accesos,
      {
        accion: datos.encendida ? 'ia_chat_encendida' : 'ia_chat_apagada',
        recurso: 'conversacion_chatwoot',
        despues: {
          chatwootConversacionId: mirada.conversacion,
          bandeja: Number(mirada.datos['inbox_id']) || null,
          chatwootUsuarioId: mirada.persona.id,
          chatwootNombre: mirada.persona.nombre,
          retoma: datos.retoma === true,
          estado,
        },
      },
      this.log,
    );
    return { registrado: true, estado };
  }
}
