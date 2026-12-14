import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { Publico } from '../../nucleo/decoradores';
import { ReceptorWebhookChatwoot } from './receptor-chatwoot';

interface PeticionWebhook {
  /** Lo deja `rawBody: true` de `main.ts`. */
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

function cabecera(peticion: PeticionWebhook, nombre: string): string | undefined {
  const valor = peticion.headers[nombre];
  return Array.isArray(valor) ? valor[0] : valor;
}

/**
 * Webhook de cuenta de Chatwoot para las acciones por etiqueta (R2
 *). `@Publico()` porque no llega con sesión de nadie: lo autentica la
 * firma HMAC de Chatwoot (`ReceptorWebhookChatwoot`), y sin ella responde 401
 * antes de leer nada. Vive bajo `/api/webhooks/`, que el limitador por IP deja
 * pasar (`app.module.ts`). La ruta es nueva y distinta de la del agent bot que
 * vivía aquí hasta ADR-018 (`/api/webhooks/chatwoot`), para que nada
 * registrado antes llegue a ella.
 */
@Controller('webhooks/chatwoot-etiquetas')
export class ControladorWebhookChatwoot {
  constructor(@Inject(ReceptorWebhookChatwoot) private readonly receptor: ReceptorWebhookChatwoot) {}

  @Post()
  @Publico()
  @HttpCode(200)
  recibir(@Req() peticion: PeticionWebhook) {
    return this.receptor.recibir({
      cuerpoCrudo: peticion.rawBody?.toString('utf8'),
      firma: cabecera(peticion, 'x-chatwoot-signature'),
      marca: cabecera(peticion, 'x-chatwoot-timestamp'),
      entrega: cabecera(peticion, 'x-chatwoot-delivery'),
    });
  }
}
