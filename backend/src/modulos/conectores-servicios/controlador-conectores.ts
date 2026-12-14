import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Optional,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico, SinCuenta } from '../../nucleo/decoradores';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';
import { coincide } from '../../nucleo/guardia-servicio';
import { PERMISO_CONEXIONES } from '../../comun/contratos';
import { proveedoresPermitidos } from '../claves-api/claves-api';
import { SaldosProveedores } from '../claves-api/saldos';
import { AvisosMarketing } from './avisos-marketing';
import { CasosAvisosPlataforma } from './avisos-plataforma';
import { CasosCopiaExterna } from './copia-externa';

type Peticion = { contexto: Contexto };

/**
 * La voz de las notas (ElevenLabs) del módulo «Conexiones»: `GET /api/conectores/elevenlabs` con su saldo y
 * `PUT …/umbral` («Avisarme cuando baje de X»).
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`) en todas, leer incluido; sin él, 403. La ruta interna del respaldo (abajo) con su token de servicio.
 * Sin cuenta (`@SinCuenta`): son del servidor, no de un negocio. Nada se guarda en la caché del navegador.
 */

@Controller('conectores')
@SinCuenta()
export class ControladorConectores {
  constructor(
    @Inject(SaldosProveedores) private readonly saldos: SaldosProveedores,
  ) {}

  /**
   * La voz de las notas (ElevenLabs): lo usado y el límite del plan, y su umbral de aviso. La clave se cambia en
   * «Inteligencia artificial › Proveedores y claves»; aquí solo se lee y se guarda el umbral.
   */
  @Get('elevenlabs')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  vistaElevenlabs() {
    return this.saldos.vistaElevenlabs(proveedoresPermitidos(process.env).has('elevenlabs'));
  }

  @Put('elevenlabs/umbral')
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  async guardarUmbralElevenlabs(@Req() p: Peticion, @Body() cuerpo: unknown) {
    await this.saldos.guardarUmbral(p.contexto, 'elevenlabs', cuerpo);
    return this.vistaElevenlabs();
  }
}

/**
 * La copia externa en Google Cloud: `GET|PUT /api/conexiones/copia-externa` y `POST …/probar`. Mismo permiso
 * del módulo «Conexiones», también al leer (403 por rol). Sin cuenta: es del servidor. Nada se guarda en la caché.
 */
@Controller('conexiones/copia-externa')
@SinCuenta()
export class ControladorCopiaExterna {
  constructor(@Inject(CasosCopiaExterna) private readonly casos: CasosCopiaExterna) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  vista() {
    return this.casos.vista();
  }

  @Put()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }

  @Post('probar')
  @Permiso(PERMISO_CONEXIONES)
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  probar(@Req() p: Peticion) {
    return this.casos.probar(p.contexto);
  }
}

/**
 * Avisos de la plataforma (162): `GET|PUT /api/conexiones/avisos-plataforma`, los correos que reciben los avisos del
 * monitoreo del servidor. Mismo permiso que la copia externa (`conexiones:administrar`), también al leer: no hay un
 * permiso aparte para ver «Conexiones». Sin cuenta: es de la plataforma. Nada se guarda en la caché.
 */
@Controller('conexiones/avisos-plataforma')
@SinCuenta()
export class ControladorAvisosPlataforma {
  constructor(@Inject(CasosAvisosPlataforma) private readonly casos: CasosAvisosPlataforma) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  vista() {
    return this.casos.vista();
  }

  @Put()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo);
  }
}

/**
 * Avisos de marketing (168): `GET|PUT /api/conexiones/avisos-marketing`, los correos que reciben el aviso cuando alguien
 * apaga el envío a Meta. Las mismas reglas y el mismo permiso que los avisos de la plataforma.
 */
@Controller('conexiones/avisos-marketing')
@SinCuenta()
export class ControladorAvisosMarketing {
  constructor(@Inject(CasosAvisosPlataforma) private readonly casos: CasosAvisosPlataforma) {}

  @Get()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  vista() {
    return this.casos.vista('marketing');
  }

  @Put()
  @Permiso(PERMISO_CONEXIONES)
  @Header('Cache-Control', 'no-store')
  guardar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardar(p.contexto, cuerpo, 'marketing');
  }
}

/** Variable con el token del respaldo del servidor. Vacía (por defecto): la ruta interna no existe (404). */
export const VARIABLE_TOKEN_RESPALDO = 'CRM_TOKEN_RESPALDO';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Guardia de `/api/interno/respaldo/*`: cómo llega la credencial de la copia externa al script del servidor.
 *
 * Tres capas, porque ninguna basta sola:
 *  1. **Solo desde dentro del contenedor de la API.** La conexión tiene que venir de 127.0.0.1 (el socket, no
 *     `X-Forwarded-For`): el nginx del panel, el agente y cualquier otro contenedor llegan por la red de Docker con su
 *     propia IP. El script del servidor entra con `docker exec crm-negocio-api node -e …`, y eso solo lo puede hacer
 *     root en el servidor.
 *  2. **Token propio** (`CRM_TOKEN_RESPALDO`, distinto del del agente): lo lee del entorno el mismo proceso que corre
 *     dentro del contenedor, así que nunca sale de él. Protege de un SSRF hacia 127.0.0.1 (una petición falsificada no
 *     lleva la cabecera). Sin la variable, la ruta responde 404.
 *  3. El nginx del panel responde 404 a `/api/interno/` desde fuera (como el resto de la API interna).
 */
@Injectable()
export class GuardiaRespaldo implements CanActivate {
  constructor(@Inject('ENTORNO_GUARDIA_RESPALDO') private readonly entorno: NodeJS.ProcessEnv) {}

  canActivate(contexto: ExecutionContext): boolean {
    const esperado = (this.entorno[VARIABLE_TOKEN_RESPALDO] ?? '').trim();
    if (esperado.length < 32) throw new ErrorNoEncontrado('No existe.');
    const peticion = contexto.switchToHttp().getRequest<{
      socket?: { remoteAddress?: string };
      headers?: Record<string, string | string[] | undefined>;
    }>();
    if (!LOOPBACK.has(peticion.socket?.remoteAddress ?? '')) throw new ErrorNoEncontrado('No existe.');
    const valor = peticion.headers?.authorization;
    const recibido = ((Array.isArray(valor) ? valor[0] : valor) ?? '').replace(/^Bearer\s+/iu, '');
    if (!coincide(recibido, esperado)) throw new ErrorNoEncontrado('No existe.');
    return true;
  }
}

@Controller('interno/respaldo')
@Publico()
@UseGuards(GuardiaRespaldo)
export class ControladorInternoRespaldo {
  constructor(
    @Inject(CasosCopiaExterna) private readonly casos: CasosCopiaExterna,
    @Inject(CasosAvisosPlataforma) private readonly avisos: CasosAvisosPlataforma,
    @Optional() @Inject(AvisosMarketing) private readonly marketing?: Pick<AvisosMarketing, 'pendientes' | 'resultado'> | null,
    @Optional() @Inject(SaldosProveedores) private readonly saldos?: Pick<SaldosProveedores, 'paraElServidor'> | null,
  ) {}

  /**
   * El saldo de cada proveedor de pago con el umbral del CRM y si está bajo (`{ proveedores: SaldoParaElServidor[] }`).
   * El monitoreo del servidor avisa por correo al cruzarlo y otra vez al recuperarse; sin umbral en el CRM, usa el suyo.
   */
  @Get('saldos')
  @Header('Cache-Control', 'no-store')
  saldosProveedores() {
    if (!this.saldos) throw new ErrorNoEncontrado('No existe.');
    const autorizados = new Set<string>(proveedoresPermitidos(process.env));
    return this.saldos.paraElServidor(autorizados);
  }

  @Get('copia-externa')
  @Header('Cache-Control', 'no-store')
  credencial() {
    return this.casos.credencial();
  }

  @Post('copia-externa/resultado')
  @HttpCode(200)
  resultado(@Body() cuerpo: unknown) {
    return this.casos.resultado(cuerpo);
  }

  @Post('copia-externa/podar')
  @HttpCode(200)
  podar(@Body() cuerpo: unknown) {
    return this.casos.podar(cuerpo);
  }

  /** 162: a quién manda los avisos el monitoreo del servidor. Contrato fijo: `{ destinatarios: string[], actualizadoEn: ISO | null }`. */
  @Get('avisos-destinatarios')
  @Header('Cache-Control', 'no-store')
  avisosDestinatarios() {
    return this.avisos.paraElServidor();
  }

  /** 168: los correos a marketing en cola (`{ avisos: AvisoMarketingParaServidor[] }`), ya redactados. */
  @Get('avisos-marketing')
  @Header('Cache-Control', 'no-store')
  avisosMarketing() {
    if (!this.marketing) throw new ErrorNoEncontrado('No existe.');
    return this.marketing.pendientes();
  }

  /** 168: el resultado del envío de uno (`{ enviado, error? }`). */
  @Post('avisos-marketing/:id')
  @HttpCode(200)
  resultadoAvisoMarketing(@Param('id') id: string, @Body() cuerpo: unknown) {
    if (!this.marketing) throw new ErrorNoEncontrado('No existe.');
    return this.marketing.resultado(id, cuerpo);
  }
}
