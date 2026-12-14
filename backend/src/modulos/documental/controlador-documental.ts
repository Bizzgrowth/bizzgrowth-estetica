import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { TAMANO_MAXIMO_DOCUMENTO } from '../../comun/contratos';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { exigirCuenta } from '../exigir';
import { origenDe } from './acceso-documental';
import { BusquedaDocumental } from './busqueda-documental';
import { CasosDocumental, nombreArchivoSeguro, type ArchivoSubido } from './casos-documental';
import { CasosVencimientos } from './casos-vencimientos';
import { CasosLecturaAsistente } from './lectura-asistente';
import { TrabajoAlarmasDocumentales } from './trabajo-alarmas';
import { TrabajoTextoDocumental } from './trabajo-texto';

interface Peticion {
  contexto: Contexto;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

/** Lo mínimo de `express.Response` que se usa aquí, sin depender de `@types/express`. */
interface RespuestaHttp {
  setHeader(nombre: string, valor: string): void;
  send(cuerpo: string | Buffer): void;
}

/** Cabecera de descarga con nombre ASCII de respaldo y el nombre real en UTF-8 (RFC 6266/5987). */
export function disposicion(nombre: string): string {
  const seguro = nombreArchivoSeguro(nombre);
  const ascii = seguro.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'documento';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(seguro)}`;
}

/**
 * `/api/documentos` (P7). Cada ruta exige su permiso (`GuardiaAcceso`); los casos
 * de uso exigen además la categoría (matriz rol ↔ categoría) y escriben el log
 * de accesos. Ninguna ruta es pública, interna (`/api/interno`) ni un webhook.
 *
 * - Documentos y vencimientos (`documento:leer`): catálogo, listado, búsqueda,
 *   detalle, descarga, corregir sus datos, subir un documento (multipart, campo `archivo`, 10 MB),
 *   registrar un vencimiento y confirmarlo (los propios; con ámbito «todos»,
 *   cualquiera).
 * - Configuración (`documento:administrar`): borrar o anular un documento, la matriz, correr las
 *   alarmas, leer el texto de los PDF y Word ya subidos (con su progreso) y lo
 *   que lee el asistente en cada categoría (cambiarlo, solo Dirección).
 * - Log: del módulo Auditoría (`auditoria:leer`), verlo y exportarlo.
 */
@Controller('documentos')
export class ControladorDocumental {
  constructor(
    @Inject(CasosDocumental) private readonly casos: CasosDocumental,
    @Inject(BusquedaDocumental) private readonly busqueda: BusquedaDocumental,
    @Inject(CasosVencimientos) private readonly vencimientos: CasosVencimientos,
    @Inject(TrabajoAlarmasDocumentales) private readonly alarmas: TrabajoAlarmasDocumentales,
    @Inject(TrabajoTextoDocumental) private readonly texto: TrabajoTextoDocumental,
    @Inject(CasosLecturaAsistente) private readonly lectura: CasosLecturaAsistente,
  ) {}

  /** Las categorías: las usan Documentos y su configuración (la matriz rol ↔ categoría). */
  @Get('catalogo')
  @Permiso('documento:leer', 'documento:administrar')
  catalogo(@Req() p: Peticion) {
    return this.casos.catalogo(p.contexto);
  }

  @Get()
  @Permiso('documento:leer')
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(p.contexto, consulta);
  }

  @Get('buscar')
  @Permiso('documento:leer')
  buscar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.busqueda.buscar(p.contexto, consulta, origenDe(p));
  }

  @Get('vencimientos')
  @Permiso('documento:leer')
  vencimientosListar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.vencimientos.listar(p.contexto, consulta);
  }

  @Get('vencimientos/:id')
  @Permiso('documento:leer')
  vencimientoDetalle(@Req() p: Peticion, @Param('id') id: string) {
    return this.vencimientos.detalle(p.contexto, id);
  }

  @Post('vencimientos')
  @Permiso('documento:leer')
  vencimientoRegistrar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.vencimientos.registrar(p.contexto, cuerpo);
  }

  /** El check: `{ estado: 'en_tramite' | 'resuelto', nota? }`. El caso exige ser responsable o administrar. */
  @Post('vencimientos/:id/confirmar')
  @Permiso('documento:leer')
  vencimientoConfirmar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.vencimientos.confirmar(p.contexto, id, cuerpo);
  }

  /** Cambia los responsables y el siguiente nivel: `{ responsables: string[], escalamientoUsuarioId?: string | null }`. */
  @Put('vencimientos/:id/responsables')
  @Permiso('documento:leer')
  vencimientoResponsables(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.vencimientos.asignarResponsables(p.contexto, id, cuerpo);
  }

  /** Corre ya las alarmas de la cuenta (prueba de aceptación de M6). Idempotente en el día. */
  @Post('alarmas/ejecutar')
  @Permiso('documento:administrar')
  alarmasEjecutar(@Req() p: Peticion) {
    return this.alarmas.evaluar(exigirCuenta(p.contexto));
  }

  /** Cómo va la lectura del texto de los PDF y Word de la cuenta. */
  @Get('texto')
  @Permiso('documento:administrar')
  textoProgreso(@Req() p: Peticion) {
    return this.texto.progreso(p.contexto);
  }

  /** «Leer el texto de los documentos ya subidos»: pone en la cola los que nunca se leyeron o fallaron. */
  @Post('texto/leer')
  @Permiso('documento:administrar')
  textoLeer(@Req() p: Peticion) {
    return this.texto.pedir(p.contexto);
  }

  /** «Lo que lee el asistente»: si se lee el texto de los archivos de cada categoría. */
  @Get('lectura-asistente')
  @Permiso('documento:administrar')
  lecturaAsistente(@Req() p: Peticion) {
    return this.lectura.vista(p.contexto);
  }

  /** Encender o apagar la lectura de una categoría sensible (`{ lee }`). Solo Dirección. */
  @Put('lectura-asistente/:codigo')
  @Permiso('documento:administrar')
  cambiarLecturaAsistente(@Req() p: Peticion, @Param('codigo') codigo: string, @Body() cuerpo: unknown) {
    return this.lectura.cambiar(p.contexto, codigo, cuerpo);
  }

  @Get('matriz')
  @Permiso('documento:administrar')
  matriz(@Req() p: Peticion) {
    return this.casos.matriz(p.contexto);
  }

  @Put('matriz')
  @Permiso('documento:administrar')
  fijarMatriz(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.fijarMatriz(p.contexto, cuerpo);
  }

  @Get('accesos')
  @Permiso('auditoria:leer')
  accesos(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.accesos(p.contexto, consulta);
  }

  @Get('accesos/exportar')
  @Permiso('auditoria:leer')
  async exportarAccesos(@Req() p: Peticion, @Query() consulta: Record<string, unknown>, @Res() res: RespuestaHttp) {
    const { formato, contenido } = await this.casos.exportarAccesos(p.contexto, consulta);
    res.setHeader('Content-Type', formato === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="accesos-documentos.${formato}"`);
    res.send(contenido);
  }

  /** Multipart: campo `archivo` (10 MB) y los demás campos como texto (`personas` y `vencimiento` en JSON). */
  @Post()
  @Permiso('documento:leer')
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: TAMANO_MAXIMO_DOCUMENTO, files: 1, fields: 20, fieldSize: 20_000 } }))
  cargar(@Req() p: Peticion, @UploadedFile() archivo: ArchivoSubido | undefined, @Body() cuerpo: unknown) {
    return this.casos.cargar(p.contexto, cuerpo, archivo ?? null, origenDe(p));
  }

  @Get(':id')
  @Permiso('documento:leer')
  detalle(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.detalle(p.contexto, id, origenDe(p));
  }

  /** Corregir título, descripción, fechas o referencia (`CambioDocumento`). Con el mismo permiso que cargar. */
  @Patch(':id')
  @Permiso('documento:leer')
  editar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editar(p.contexto, id, cuerpo);
  }

  /** Borrar (o anular, si su categoría se conserva por ley). `{ motivo? }`. Solo quien configura Documentos. */
  @Delete(':id')
  @Permiso('documento:administrar')
  borrar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.borrar(p.contexto, id, cuerpo);
  }

  @Get(':id/archivo')
  @Permiso('documento:leer')
  async archivo(@Req() p: Peticion, @Param('id') id: string, @Res() res: RespuestaHttp) {
    const archivo = await this.casos.archivo(p.contexto, id, origenDe(p));
    res.setHeader('Content-Type', archivo.tipoMime === 'text/plain' ? 'text/plain; charset=utf-8' : archivo.tipoMime);
    res.setHeader('Content-Disposition', disposicion(archivo.nombre));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(archivo.contenido);
  }
}
