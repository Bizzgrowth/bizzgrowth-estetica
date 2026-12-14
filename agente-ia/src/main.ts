import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Configuracion } from './nucleo/configuracion';

async function main(): Promise<void> {
  // `rawBody`: la firma de Chatwoot se calcula sobre los bytes exactos del
  // cuerpo; reserializar el JSON la rompería.
  const aplicacion = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'], rawBody: true });
  aplicacion.enableShutdownHooks();
  await aplicacion.listen(aplicacion.get(Configuracion).puerto, '0.0.0.0');
}

void main();
