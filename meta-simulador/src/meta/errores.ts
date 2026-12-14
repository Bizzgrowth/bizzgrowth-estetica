import { randomBytes } from 'node:crypto';

/**
 * Error con el formato de la Cloud API
 * (meta/partner/fuentes/error-codes.md:24-52): `message` = «(#código) título»,
 * `type`, `code`, `error_data.{messaging_product, details}`, `fbtrace_id`.
 * Chatwoot guarda `error.message` como `external_error` del mensaje y lo marca
 * `failed` (base_service.rb:44-55).
 */
export interface ErrorMeta {
  error: {
    message: string;
    type: string;
    code: number;
    error_data: { messaging_product: 'whatsapp'; details: string };
    fbtrace_id: string;
  };
}

export interface RespuestaError {
  status: number;
  cuerpo: ErrorMeta;
}

/**
 * Títulos: el texto de la columna de descripción de error-codes.md (línea
 * citada), salvo 100 y 131009, que salen de los ejemplos de respuesta (:210,
 * :227). No se inventan títulos que la página no trae.
 */
export const CODIGOS = {
  PARAMETRO_INVALIDO: { code: 100, titulo: 'Invalid parameter' }, // :210
  LIMITE: { code: 130429, titulo: 'Rate limit hit' }, // :58-69
  FALTA_PARAMETRO: { code: 131008, titulo: 'The request is missing a required parameter' }, // :165
  VALOR_INVALIDO: { code: 131009, titulo: 'Parameter value is not valid' }, // :227
  NO_ENTREGABLE: { code: 131026, titulo: 'Unable to deliver message' }, // :169
  TIPO_NO_SOPORTADO: { code: 131051, titulo: 'Unsupported message type' }, // :176
  MEDIA_NO_SUBIDA: { code: 131053, titulo: 'Unable to upload the media used in the message' }, // :178
  PARAMETROS_PLANTILLA: {
    code: 132000,
    titulo: 'The number of variable parameter values included in the request did not match the number of variable parameters defined in the template',
  }, // :181
  PLANTILLA_NO_EXISTE: {
    code: 132001,
    titulo: 'The template does not exist in the specified language or the template has not been approved',
  }, // :182
} as const;

export type Codigo = (typeof CODIGOS)[keyof typeof CODIGOS];

export function errorMeta(codigo: Codigo, details: string, status = 400): RespuestaError {
  return {
    status,
    cuerpo: {
      error: {
        message: `(#${codigo.code}) ${codigo.titulo}`,
        type: 'OAuthException',
        code: codigo.code,
        error_data: { messaging_product: 'whatsapp', details },
        fbtrace_id: `SIM${randomBytes(8).toString('base64url')}`,
      },
    },
  };
}
