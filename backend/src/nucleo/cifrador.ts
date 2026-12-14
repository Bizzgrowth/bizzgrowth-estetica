import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Configuracion } from './configuracion';

@Injectable()
export class Cifrador {
  constructor(private readonly configuracion: Configuracion) {}

  cifrar(plano: string): string {
    const iv = randomBytes(12);
    const cifrador = createCipheriv('aes-256-gcm', this.configuracion.cifradoClave, iv);
    const datos = Buffer.concat([cifrador.update(plano, 'utf8'), cifrador.final()]);
    const tag = cifrador.getAuthTag();
    return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${datos.toString('base64url')}`;
  }

  descifrar(sobre: string): string {
    const partes = sobre.split('.');
    const version = partes[0];
    const iv = partes[1];
    const tag = partes[2];
    const datos = partes[3];
    // `datos` vacío es válido: es el sobre de un texto vacío (cifrar('')).
    if (version !== 'v1' || !iv || !tag || datos === undefined) throw new Error('sobre_cifrado_invalido');
    const descifrador = createDecipheriv('aes-256-gcm', this.configuracion.cifradoClave, Buffer.from(iv, 'base64url'));
    descifrador.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([descifrador.update(Buffer.from(datos, 'base64url')), descifrador.final()]).toString('utf8');
  }

  sellar(valor: string | null): string | null {
    if (!valor) return null;
    return this.cifrar(valor);
  }

  abrir(valor: string | null): string | null {
    if (!valor) return null;
    return this.descifrar(valor);
  }
}

@Injectable()
export class SelladorBusqueda {
  constructor(private readonly configuracion: Configuracion) {}
  hash(valor: string): string {
    return createHmac('sha256', this.configuracion.hmacClave).update(valor).digest('hex');
  }
}
