import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { Configuracion } from './nucleo/configuracion';
import { cabecerasSegurasApi } from './nucleo/cabeceras-api';
import { FiltroErrores } from './nucleo/filtro-errores';
import { corsConBotonesIa, origenChatwootDe } from './modulos/chatwoot-botones/cors';
import { lectorComprobante } from './nucleo/lector-comprobante';

/** `body-parser` (dependencia de `@nestjs/platform-express`) sin sus tipos: solo su lector JSON. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lectorJsonGrande = (require('body-parser') as { json: (opciones: { limit: string | number }) => (req: unknown, res: unknown, next: (error?: unknown) => void) => void }).json;

async function main(): Promise<void> {
  // El worker (ADR-018) levanta los mismos módulos sin abrir HTTP: consume las
  // colas y nada más. Lee la variable directamente porque Configuracion vive
  // dentro del contenedor de Nest, que todavía no existe aquí.
  if ((process.env.MODO_PROCESO ?? '').trim().toLowerCase() === 'worker') {
    const contexto = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
    // Al recibir SIGTERM cierra los trabajadores con orden: el trabajo activo
    // termina o vuelve a la cola, en vez de quedar a medias.
    contexto.enableShutdownHooks();
    return;
  }

  // `rawBody` guarda los bytes exactos del cuerpo. Lo necesita la firma de los
  // webhooks: se calcula sobre lo que envió el emisor, y reserializar el JSON
  // cambiaría espacios u orden de claves, de modo que la comprobación fallaría
  // siempre y el webhook quedaría inutilizable.
  const aplicacion = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log'],
    rawBody: true,
  });
  cabecerasSegurasApi(aplicacion);
  // Tope del cuerpo JSON: 300 KB en vez de los 100 KB por defecto de Express,
  // para que quepa la foto de perfil (`POST /api/perfil/foto`, hasta 200 KB
  // decodificados ≈ 273 KB en base64; 066). Va antes de `listen`, así Nest no
  // monta el suyo, y respeta `rawBody` (la firma de los webhooks sigue igual).
  // «Cargar base a Chatwoot» sube hasta 10.000 filas (teléfono, nombre, etiqueta y nota; ≤ 1,5 M caracteres, que en
  // UTF-8 y con el escape de JSON caben en 3 MB). Solo esa ruta: se registra antes y, como el JSON ya quedó leído
  // (`req._body`), el lector de 300 KB de abajo no lo vuelve a leer. No lleva `rawBody`: ningún webhook firma esa ruta.
  aplicacion.use('/api/carga-base', lectorJsonGrande({ limit: '3mb' }));
  // «Cargar clientes» sube hasta 20.000 filas (≤ 3,5 M caracteres; con el escape de JSON, ≤ 8 MB).
  aplicacion.use('/api/carga-clientes', lectorJsonGrande({ limit: '8mb' }));
  // fase 2: el material de las asesoras (imágenes de hasta ~4 MB en base64) entra por la carga interna, con token.
  aplicacion.use('/api/interno/catalogo-agente/carga', lectorJsonGrande({ limit: '12mb' }));
  // El material que el negocio agrega desde «Inteligencia artificial › Material para enviar» (PDF o imagen de hasta 5 MB, en base64).
  aplicacion.use('/api/catalogo-agente/material', lectorJsonGrande({ limit: '8mb' }));
  // El comprobante de un pago (foto o PDF de hasta 5 MB, en base64): su propio tope, y un cuerpo mayor responde 413
  // con mensaje en vez de caer al error genérico.
  aplicacion.use('/api/pagos/:id/comprobante', lectorComprobante(lectorJsonGrande));
  aplicacion.useBodyParser('json', { limit: '300kb' });
  const configuracion = aplicacion.get(Configuracion);
  aplicacion.setGlobalPrefix('api');
  // Lo que responde la API son datos del negocio: el navegador no los guarda. Al entrar (POST /api/sesion) y al salir,
  // además, se vacía el caché del navegador para este sitio: una respuesta vieja guardada (p. ej. una redirección de
  // cuando el servidor se reiniciaba) dejaba peticiones sin salir nunca y el panel decía «Elige un negocio».
  aplicacion.use('/api', (pet: { method: string; path: string }, res: { setHeader(n: string, v: string): void }, siguiente: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    if (pet.method === 'POST' && (pet.path === '/sesion' || pet.path === '/sesion/cerrar')) res.setHeader('Clear-Site-Data', '"cache"');
    siguiente();
  });
  // el CORS de siempre, salvo en /api/chatwoot-botones/*, que solo acepta el origen de
  // Chatwoot (CRM_CHATWOOT_ORIGEN) con las cabeceras X-Cw-* y sin cookies (modulos/chatwoot-botones/cors.ts).
  aplicacion.enableCors(
    corsConBotonesIa(
      { origin: configuracion.corsOrigen, allowedHeaders: ['Authorization', 'Content-Type', 'X-Cuenta-Id', 'X-Dispositivo'], exposedHeaders: ['X-Solicitud-Id'] },
      origenChatwootDe(),
    ),
  );
  aplicacion.useGlobalFilters(new FiltroErrores());
  aplicacion.enableShutdownHooks();
  await aplicacion.listen(configuracion.puerto, '0.0.0.0');
}

void main();
