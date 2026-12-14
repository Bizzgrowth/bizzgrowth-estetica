import type { DocumentosParaEnviar, EnvioDocumentoVista } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';

/**
 * Lo que la ficha de Chatwoot usa de «Enviar por chat» (`CasosEnvioDocumental`): la lista de lo que quien mira puede
 * enviar y el envío, con el contexto de su usuario del CRM vinculado. Va por un símbolo para que la ficha no importe el
 * caso de uso (que importa, a su vez, la ficha).
 */
export const ENVIO_DOCUMENTAL_FICHA = Symbol('EnvioDocumentalFicha');

export interface PuertoEnvioDocumentalFicha {
  enviables(contexto: Contexto): Promise<DocumentosParaEnviar>;
  enviar(contexto: Contexto, documentoId: string, cuerpo: unknown): Promise<EnvioDocumentoVista>;
}
