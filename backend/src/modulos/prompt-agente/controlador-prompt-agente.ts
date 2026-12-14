import { Controller, Get, Inject, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosPromptAgente } from './casos-prompt-agente';

type Peticion = { contexto: Contexto };

/**
 * `GET /api/prompt-agente`: el prompt principal del agente que
 * corre, sus reglas por código, el cerebro y los interruptores que no son
 * secretos. Solo lectura y con la sesión del CRM, como cualquier ruta del
 * panel: la usan `/panel/prompt-ia` y la Dashboard App `/chatwoot-prompt-ia`.
 * No hay ruta para cambiar nada: el prompt vive en el código del agente.
 */
@Controller('prompt-agente')
export class ControladorPromptAgente {
  constructor(@Inject(CasosPromptAgente) private readonly casos: CasosPromptAgente) {}

  // El mismo literal que PERMISO_PROMPT_AGENTE (casos-prompt-agente.ts); la prueba exige que coincidan.
  @Get()
  @Permiso('ia:gestionar')
  ver(@Req() p: Peticion) {
    return this.casos.ver(p.contexto);
  }
}
