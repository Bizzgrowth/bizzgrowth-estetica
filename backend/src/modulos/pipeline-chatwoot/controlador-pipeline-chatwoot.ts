import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { ResultadoMovimiento } from '../../comun/contratos';
import { Publico } from '../../nucleo/decoradores';
import { ServicioPipelineChatwoot, type Cabeceras, type EstadoPipelineChatwoot, type TableroChatwoot } from './servicio-pipeline-chatwoot';

interface PeticionConCabeceras {
  headers: Cabeceras;
}

/**
 * las rutas del «Pipeline» del menú de Chatwoot
 * (`frontend-crm/public/chatwoot/pipeline.js`).
 *
 *   GET  /api/chatwoot-botones/pipeline                lo que ve quien está en Chatwoot ({activo:false} si está apagado)
 *   GET  /api/chatwoot-botones/pipeline/:id/tablero    las columnas, con la conversación de Chatwoot de cada tarjeta
 *   POST /api/chatwoot-botones/pipeline/:id/mover      {persona:{tipo,id}, etapaId, desdeEtapaId} — las reglas del panel
 *
 * Bajo `/api/chatwoot-botones/` A PROPÓSITO: es el prefijo al que `chatwoot-botones/cors.ts`  * da CORS solo para `CRM_CHATWOOT_ORIGEN`, sin cookies y con las cabeceras `X-Cw-*`; así este frente
 * no toca `main.ts` ni el CORS del resto del CRM. Lo fija la prueba de este módulo.
 *
 * `@Publico()` porque quien llama no tiene sesión en el CRM: la tiene en Chatwoot, y el servicio la
 * comprueba contra Chatwoot antes de hacer nada (sin sesión válida de la cuenta, 401).
 */
@Controller('chatwoot-botones/pipeline')
export class ControladorPipelineChatwoot {
  constructor(@Inject(ServicioPipelineChatwoot) private readonly servicio: ServicioPipelineChatwoot) {}

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  estado(@Req() peticion: PeticionConCabeceras): Promise<EstadoPipelineChatwoot> {
    return this.servicio.estado(peticion.headers);
  }

  @Get(':id/tablero')
  @Publico()
  @Header('Cache-Control', 'no-store')
  tablero(@Req() peticion: PeticionConCabeceras, @Param('id') id: string): Promise<TableroChatwoot> {
    return this.servicio.tablero(peticion.headers, id);
  }

  @Post(':id/mover')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  mover(@Req() peticion: PeticionConCabeceras, @Param('id') id: string, @Body() cuerpo: unknown): Promise<ResultadoMovimiento> {
    return this.servicio.mover(peticion.headers, id, cuerpo);
  }
}
