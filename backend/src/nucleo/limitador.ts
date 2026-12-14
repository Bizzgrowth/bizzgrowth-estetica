import { Injectable } from '@nestjs/common';
import { ipDelCliente } from './traza';
import { ErrorAplicacion } from './errores-http';

/** 429: demasiadas peticiones. No existía en el catálogo de errores. */
export class ErrorDemasiadasPeticiones extends ErrorAplicacion {
  readonly codigo = 'demasiadas_peticiones' as const;
  readonly estadoHttp = 429;
  constructor(mensaje = 'Demasiadas peticiones. Espera un momento.') {
    super(mensaje, []);
  }
}

/** Peticiones por minuto de cada IP sin sesión. */
const LIMITE_POR_MINUTO = 100;
/**
 * Peticiones por minuto de cada persona con sesión válida.
 *
 * Con 100 el panel sacaba al login con uso normal: cada pantalla pide de 5 a 15 cosas a la vez (el Dashboard, 12
 * bloques; Supervisión, Campañas y Pipeline, de 6 a 10), el sondeo de fondo suma la versión de Chatwoot cada 15 s y
 * las listas cada 60 s, y la ficha del chat en Chatwoot pide con el mismo token. Recorrer 8 o 10 pantallas en un minuto
 * pasaba de 100 y el siguiente `GET /api/sesion/yo` recibía 429. Una sesión válida ya identifica a la persona (no se
 * puede inventar), así que su tope es el de un uso intenso real, no el de una ráfaga anónima.
 */
const LIMITE_USUARIO_POR_MINUTO = 600;
/** Intentos de inicio de sesión por IP y minuto: mucho más estricto. */
const LIMITE_LOGIN_POR_MINUTO = 10;
const VENTANA_MS = 60_000;

interface Marca {
  cuenta: number;
  expira: number;
}

/**
 * Límite de peticiones por clave (persona o IP: {@link claveDelLimite}), en memoria del proceso.
 *
 * En memoria y no en Redis a propósito: hoy corre un solo contenedor de API,
 * y un contador local no añade una dependencia al camino de cada petición.
 * Cuando haya varias réplicas habrá que moverlo a Redis, porque entonces cada
 * una contaría por su cuenta; queda anotado aquí para que la decisión sea
 * explícita y no un olvido.
 *
 * El objetivo es frenar fuerza bruta y ráfagas accidentales, no defenderse de
 * un ataque distribuido: eso corresponde al proxy de entrada (Traefik, ADR-007).
 */
/** El tope de una clave: el inicio de sesión, una persona con sesión o una IP sin ella. */
function topeDe(clave: string, estricto: boolean): number {
  if (estricto) return LIMITE_LOGIN_POR_MINUTO;
  return clave.startsWith('usuario:') ? LIMITE_USUARIO_POR_MINUTO : LIMITE_POR_MINUTO;
}

@Injectable()
export class Limitador {
  private readonly marcas = new Map<string, Marca>();
  private ultimaLimpieza = Date.now();

  /**
   * Registra una petición y decide si se deja pasar.
   *
   * @param clave IP o identificador del origen.
   * @param estricto Para rutas de autenticación, donde el límite es menor.
   */
  permitir(clave: string, estricto = false): boolean {
    const ahora = Date.now();
    this.limpiar(ahora);

    const tope = topeDe(clave, estricto);
    const llave = estricto ? `login:${clave}` : clave;
    const marca = this.marcas.get(llave);

    if (!marca || marca.expira <= ahora) {
      this.marcas.set(llave, { cuenta: 1, expira: ahora + VENTANA_MS });
      return true;
    }
    if (marca.cuenta >= tope) return false;
    marca.cuenta += 1;
    return true;
  }

  /** Cuántas peticiones le quedan a esa clave en la ventana actual. */
  restantes(clave: string, estricto = false): number {
    const tope = topeDe(clave, estricto);
    const marca = this.marcas.get(estricto ? `login:${clave}` : clave);
    if (!marca || marca.expira <= Date.now()) return tope;
    return Math.max(0, tope - marca.cuenta);
  }

  /** Segundos hasta que se abre la ventana de esa clave (para `Retry-After`); al menos 1. */
  segundosParaReintentar(clave: string, estricto = false): number {
    const marca = this.marcas.get(estricto ? `login:${clave}` : clave);
    if (!marca) return 1;
    return Math.max(1, Math.ceil((marca.expira - Date.now()) / 1000));
  }

  /**
   * Descarta las ventanas vencidas. Se hace de vez en cuando y no en cada
   * petición: recorrer el mapa entero por cada llamada sería peor que el
   * problema que resuelve.
   */
  private limpiar(ahora: number): void {
    if (ahora - this.ultimaLimpieza < VENTANA_MS) return;
    this.ultimaLimpieza = ahora;
    for (const [llave, marca] of this.marcas) {
      if (marca.expira <= ahora) this.marcas.delete(llave);
    }
  }
}

/**
 * de quién se cuentan las peticiones.
 *
 * Antes era `req.ip`, que en producción es la IP del nginx del panel (todo entra por Caddy y por ese nginx; ver
 * `nucleo/traza.ts`): TODAS las personas del CRM compartían los 100 por minuto y los 10 inicios de sesión por minuto.
 * Un panel abierto pide la versión de Chatwoot cada 15 s y refresca su lista cada 60 s, así que una decena de asesoras
 * con el panel abierto se acercaba al tope y la siguiente recibía 429 («Demasiadas peticiones»).
 *
 * Ahora:
 *  - con una sesión válida (`Authorization: Bearer` que verifica), la persona: `usuario:<id>`. Verificar la firma cuesta
 *    microsegundos y un token inventado no la pasa, así que nadie se hace pasar por otra para gastarle la cuota;
 *  - sin sesión (o con una que no verifica) y siempre en el inicio de sesión, la IP del cliente con la misma regla de
 *    proxies de confianza que la trazabilidad (`ipDelCliente`): `ip:<ip>`. Las asesoras de una sede comparten IP
 *    pública, pero solo para lo que se pide sin sesión.
 */
export function claveDelLimite(
  cabeceras: Record<string, string | string[] | undefined>,
  ipSocket: string,
  esAutenticacion: boolean,
  leerUsuario: (token: string) => string | null,
): string {
  if (!esAutenticacion) {
    const autorizacion = cabeceras['authorization'];
    const valor = Array.isArray(autorizacion) ? autorizacion[0] : autorizacion;
    const token = valor?.startsWith('Bearer ') ? valor.slice(7).trim() : '';
    const usuario = token ? leerUsuario(token) : null;
    if (usuario) return `usuario:${usuario}`;
  }
  const xff = cabeceras['x-forwarded-for'];
  const { ip } = ipDelCliente(Array.isArray(xff) ? xff.join(',') : (xff ?? ''), ipSocket);
  return `ip:${ip ?? ipSocket}`;
}
