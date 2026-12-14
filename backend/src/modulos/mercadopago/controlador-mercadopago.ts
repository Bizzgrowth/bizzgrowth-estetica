import { Body, Controller, Get, Header, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import { PERMISO_CONEXIONES } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, Publico, SinCuenta } from '../../nucleo/decoradores';
import { CasosConectorMercadoPago } from './conector-mercadopago';
import { ReceptorAvisosMercadoPago } from './receptor-mercadopago';

type Peticion = { contexto: Contexto };

/**
 * La fila de Mercado Pago en «Conexiones»: `GET /api/conectores/mercadopago` (la fila), `PUT` (guardar; un campo
 * ausente no cambia) y `POST …/probar`. Mismo permiso que las otras conexiones (`conexiones:administrar`), también al
 * leer. Sin cuenta: es del servidor. Nada se guarda en la caché del navegador.
 */
@Controller('conectores/mercadopago')
@SinCuenta()
export class ControladorConectorMercadoPago {
  constructor(@Inject(CasosConectorMercadoPago) private readonly casos: CasosConectorMercadoPago) {}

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

interface PeticionAviso {
  /** Lo deja `rawBody: true` de `main.ts`. */
  rawBody?: Buffer;
  originalUrl?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

function cabecera(peticion: PeticionAviso, nombre: string): string | undefined {
  const valor = peticion.headers[nombre];
  return Array.isArray(valor) ? valor[0] : valor;
}

/**
 * Los avisos de pagos de Mercado Pago: `POST /api/webhooks/mercadopago`. `@Publico()` porque no llega con sesión de
 * nadie: lo autentica la firma `x-signature`. Vive bajo `/api/webhooks/`, que el limitador por IP deja pasar. Responde
 * 200 a lo que se acepta (Mercado Pago espera 200 o 201), 401 a lo que no se puede verificar y 503 si no se pudo leer el
 * pago (Mercado Pago lo reintenta). Los parámetros se leen de la dirección cruda, sin que el servidor los transforme.
 */
@Controller('webhooks/mercadopago')
export class ControladorAvisosMercadoPago {
  constructor(@Inject(ReceptorAvisosMercadoPago) private readonly receptor: ReceptorAvisosMercadoPago) {}

  @Post()
  @Publico()
  @HttpCode(200)
  recibir(@Req() peticion: PeticionAviso) {
    const ruta = peticion.originalUrl ?? peticion.url ?? '';
    const consulta = new URLSearchParams(ruta.includes('?') ? ruta.slice(ruta.indexOf('?') + 1) : '');
    return this.receptor.recibir({
      xSignature: cabecera(peticion, 'x-signature'),
      xRequestId: cabecera(peticion, 'x-request-id'),
      dataId: consulta.get('data.id') ?? undefined,
      tipoConsulta: consulta.get('type') ?? consulta.get('topic') ?? undefined,
      cuerpoCrudo: peticion.rawBody?.toString('utf8'),
    });
  }
}
