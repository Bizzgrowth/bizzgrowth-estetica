import { Logger } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';
import { ControladorPipelineChatwoot } from './controlador-pipeline-chatwoot';
import { OPCIONES_PIPELINE_CHATWOOT, opcionesPipelineChatwoot } from './opciones';
import { ServicioPipelineChatwoot } from './servicio-pipeline-chatwoot';

/**
 * lo que `app.module.ts` registra. `ServicioPipelineChatwoot` usa `CasosPipelineAsesoras`
 * (PROVEEDORES_PIPELINE_ASESORAS), `SincronizadorChatwoot` y `BaseDatos`, que ya registra `app.module.ts`.
 */
export const CONTROLADORES_PIPELINE_CHATWOOT = [ControladorPipelineChatwoot];

export const PROVEEDORES_PIPELINE_CHATWOOT = [
  {
    provide: OPCIONES_PIPELINE_CHATWOOT,
    inject: [Configuracion],
    useFactory: (c: Configuracion) => opcionesPipelineChatwoot(c.chatwoot, process.env, (m) => new Logger('PipelineChatwoot').error(m)),
  },
  ServicioPipelineChatwoot,
];
