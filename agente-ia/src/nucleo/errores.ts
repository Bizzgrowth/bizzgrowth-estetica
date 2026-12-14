import { HttpException, HttpStatus } from '@nestjs/common';

/** 401 con un mensaje que se puede mostrar en el log del emisor. */
export class ErrorNoAutenticado extends HttpException {
  constructor(mensaje: string) {
    super({ codigo: 'no_autenticado', mensaje }, HttpStatus.UNAUTHORIZED);
    // Con un objeto como respuesta, HttpException deja un `message` genérico;
    // el log tiene que decir qué falló (firma, ventana, secreto).
    this.message = mensaje;
  }
}

/**
 * Fallo de un servicio del que dependemos (CRM o Chatwoot). Se distingue de
 * un error propio para que la cola lo reintente y el log diga a quién mirar.
 */
export class ErrorDependencia extends Error {
  constructor(
    readonly servicio: 'crm' | 'chatwoot',
    mensaje: string,
    readonly estado: number | null = null,
    /** el cuerpo de un 422 (`CuerpoError` con `detalles`), para explicarle al modelo qué falta. No va al log. */
    readonly cuerpo: unknown = null,
  ) {
    super(`${servicio}: ${mensaje}`);
  }
}
