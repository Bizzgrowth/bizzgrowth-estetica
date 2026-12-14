import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosInventario } from './casos-inventario';

type Peticion = { contexto: Contexto };

/**
 * `/api/inventario` (módulo «Inventario», 166). Todo pide `inventario:gestionar`, el permiso del módulo, salvo ajustar
 * a mano y aprobar un arqueo, que piden su acción reservada `inventario:aprobar-ajustes`. Sin el permiso, 403.
 *
 *   GET  /inventario/resumen                   alertas: bajo el mínimo y lotes vencidos o por vencer
 *   PUT  /inventario/configuracion             { diasAvisoVencimiento }
 *   GET  /inventario/productos                 ?buscar&tipo&inactivos=si
 *   GET  /inventario/productos/codigo/:codigo  el producto del código de barras (404: no existe)
 *   GET  /inventario/productos/:id/lotes       sus lotes con existencias totales
 *   POST /inventario/productos   PATCH /inventario/productos/:id
 *   GET  /inventario/bodegas     POST /inventario/bodegas   PATCH /inventario/bodegas/:id
 *   GET  /inventario/existencias               ?bodegaId&productoId
 *   GET  /inventario/movimientos               ?bodegaId&productoId&tipo&limite
 *   POST /inventario/movimientos               entrada, salida o traslado
 *   POST /inventario/ajustes                   ajuste a mano (aprobar-ajustes)
 *   GET  /inventario/arqueos     POST /inventario/arqueos { bodegaId }   GET /inventario/arqueos/:id
 *   PUT  /inventario/arqueos/:id/conteo        { loteId, contado }
 *   POST /inventario/arqueos/:id/aprobar       (aprobar-ajustes)
 *   POST /inventario/arqueos/:id/descartar
 */
@Controller('inventario')
export class ControladorInventario {
  constructor(@Inject(CasosInventario) private readonly casos: CasosInventario) {}

  @Get('resumen')
  @Permiso('inventario:gestionar')
  resumen(@Req() p: Peticion) {
    return this.casos.resumen(p.contexto);
  }

  @Put('configuracion')
  @Permiso('inventario:gestionar')
  configuracion(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.guardarConfiguracion(p.contexto, cuerpo);
  }

  @Get('productos')
  @Permiso('inventario:gestionar')
  productos(@Req() p: Peticion, @Query() q: Record<string, unknown>) {
    return this.casos.listarProductos(p.contexto, { buscar: q['buscar'], tipo: q['tipo'], inactivos: q['inactivos'] });
  }

  @Get('productos/codigo/:codigo')
  @Permiso('inventario:gestionar')
  porCodigo(@Req() p: Peticion, @Param('codigo') codigo: string) {
    return this.casos.productoPorCodigo(p.contexto, codigo);
  }

  @Get('productos/:id/lotes')
  @Permiso('inventario:gestionar')
  lotes(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.lotesDeProducto(p.contexto, id);
  }

  @Post('productos')
  @Permiso('inventario:gestionar')
  crearProducto(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearProducto(p.contexto, cuerpo);
  }

  @Patch('productos/:id')
  @Permiso('inventario:gestionar')
  editarProducto(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarProducto(p.contexto, id, cuerpo);
  }

  @Get('bodegas')
  @Permiso('inventario:gestionar')
  bodegas(@Req() p: Peticion) {
    return this.casos.listarBodegas(p.contexto);
  }

  @Post('bodegas')
  @Permiso('inventario:gestionar')
  crearBodega(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.crearBodega(p.contexto, cuerpo);
  }

  @Patch('bodegas/:id')
  @Permiso('inventario:gestionar')
  editarBodega(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.editarBodega(p.contexto, id, cuerpo);
  }

  @Get('existencias')
  @Permiso('inventario:gestionar')
  existencias(@Req() p: Peticion, @Query() q: Record<string, unknown>) {
    return this.casos.existencias(p.contexto, { bodegaId: q['bodegaId'], productoId: q['productoId'] });
  }

  @Get('movimientos')
  @Permiso('inventario:gestionar')
  movimientos(@Req() p: Peticion, @Query() q: Record<string, unknown>) {
    return this.casos.movimientos(p.contexto, { bodegaId: q['bodegaId'], productoId: q['productoId'], tipo: q['tipo'], limite: q['limite'] });
  }

  @Post('movimientos')
  @Permiso('inventario:gestionar')
  registrar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.registrarMovimiento(p.contexto, cuerpo);
  }

  @Post('ajustes')
  @Permiso('inventario:aprobar-ajustes')
  ajustar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.ajustar(p.contexto, cuerpo);
  }

  @Get('arqueos')
  @Permiso('inventario:gestionar')
  arqueos(@Req() p: Peticion) {
    return this.casos.arqueos(p.contexto);
  }

  @Post('arqueos')
  @Permiso('inventario:gestionar')
  abrirArqueo(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.abrirArqueo(p.contexto, cuerpo);
  }

  @Get('arqueos/:id')
  @Permiso('inventario:gestionar')
  arqueo(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.arqueo(p.contexto, id);
  }

  @Put('arqueos/:id/conteo')
  @Permiso('inventario:gestionar')
  contar(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.contar(p.contexto, id, cuerpo);
  }

  @Post('arqueos/:id/aprobar')
  @HttpCode(200)
  @Permiso('inventario:aprobar-ajustes')
  aprobar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.aprobarArqueo(p.contexto, id);
  }

  @Post('arqueos/:id/descartar')
  @HttpCode(200)
  @Permiso('inventario:gestionar')
  descartar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.descartarArqueo(p.contexto, id);
  }
}
