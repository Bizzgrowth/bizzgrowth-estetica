import { createHmac, timingSafeEqual } from 'crypto';
import { ErrorNoAutenticado } from './errores-http';

/**
 * Tolerancia del sello de tiempo: ±5 minutos.
 *
 * Sin ventana, una petición firmada capturada hoy seguiría siendo válida
 * mañana. Con ella, quien la intercepte tiene cinco minutos para reenviarla, y
 * la deduplicación por identificador de evento cubre ese hueco.
 */
const TOLERANCIA_SEGUNDOS = 300;

export interface FirmaRecibida {
  /** Cuerpo crudo, tal como llegó: firmar el JSON reserializado no cuadra. */
  cuerpoCrudo: string;
  firma: string;
  marcaTiempo: string;
}

/**
 * Verificación de webhooks entrantes.
 *
 * La usarán Chatwoot, Meta y Mercado Pago cuando se conecten. Está aquí desde
 * ahora para que un webhook nuevo no pueda nacer sin firma: cuando lleguen las
 * credenciales, lo único que falta es el secreto de cada proveedor.
 */
export class VerificadorFirma {
  constructor(private readonly secreto: string) {}

  /**
   * Firma esperada: HMAC-SHA256 de «marcaTiempo.cuerpo».
   *
   * Se incluye la marca de tiempo dentro de lo firmado —y no solo como
   * cabecera aparte— para que no se pueda cambiar sin invalidar la firma.
   */
  calcular(cuerpoCrudo: string, marcaTiempo: string): string {
    return createHmac('sha256', this.secreto).update(`${marcaTiempo}.${cuerpoCrudo}`).digest('hex');
  }

  /**
   * Comprueba firma y ventana temporal. Lanza si algo no cuadra: un webhook
   * que no se puede verificar se rechaza, nunca se procesa «por si acaso».
   */
  verificar(recibida: FirmaRecibida, ahora: Date = new Date()): void {
    const segundos = Number(recibida.marcaTiempo);
    if (!Number.isFinite(segundos)) {
      throw new ErrorNoAutenticado('Marca de tiempo del webhook inválida.');
    }
    const desfase = Math.abs(Math.floor(ahora.getTime() / 1000) - segundos);
    if (desfase > TOLERANCIA_SEGUNDOS) {
      throw new ErrorNoAutenticado('El webhook llegó fuera de la ventana de tiempo permitida.');
    }

    const esperada = this.calcular(recibida.cuerpoCrudo, recibida.marcaTiempo);
    if (!this.iguales(esperada, recibida.firma)) {
      throw new ErrorNoAutenticado('La firma del webhook no es válida.');
    }
  }

  /** Comparación en tiempo constante: una firma no debe filtrarse por el reloj. */
  private iguales(esperada: string, recibida: string): boolean {
    const a = Buffer.from(esperada, 'utf8');
    const b = Buffer.from(recibida ?? '', 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
