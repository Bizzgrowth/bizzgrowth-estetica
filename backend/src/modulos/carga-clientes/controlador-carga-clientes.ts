import { Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosCargaClientes } from './casos-carga-clientes';

type Peticion = { contexto: Contexto };

/**
 * `/api/carga-clientes`: «Clientes › Cargar clientes».
 *
 * Es el nivel de administración del módulo Clientes: `cliente:eliminar`, la acción reservada del módulo (hoy, Gestión
 * del negocio y la plataforma). Crea y completa miles de fichas de clientes de una vez, así que no basta
 * `cliente:leer` (que tienen asesoras y profesionales con ámbito «propios»). Sin permisos nuevos (un permiso por
 * módulo, 080).
 *
 * El cuerpo admite hasta 8 MB (`main.ts`): ~20.000 filas con nombres, apellidos, documento, celular, correo, fecha y
 * dirección no caben en los 300 KB del resto de la API.
 */
@Controller('carga-clientes')
export class ControladorCargaClientes {
  constructor(@Inject(CasosCargaClientes) private readonly casos: CasosCargaClientes) {}

  /** `{ contenido }`: el resumen (nuevos, ya clientes, leads, repetidas, con error). No escribe nada. */
  @Post('revisar')
  @Permiso('cliente:eliminar')
  @SoloLee()
  revisar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.revisar(p.contexto, cuerpo);
  }

  @Get()
  @Permiso('cliente:eliminar')
  listar(@Req() p: Peticion) {
    return this.casos.listar(p.contexto);
  }

  /** `{ nombre, contenido, leads? }`: la pone en marcha en segundo plano. */
  @Post()
  @Permiso('cliente:eliminar')
  iniciar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.iniciar(p.contexto, cuerpo);
  }

  @Get(':id')
  @Permiso('cliente:eliminar')
  detalle(@Req() p: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.detalle(p.contexto, id);
  }

  @Post(':id/cancelar')
  @Permiso('cliente:eliminar')
  cancelar(@Req() p: Peticion, @Param('id', ParseUUIDPipe) id: string) {
    return this.casos.cancelar(p.contexto, id);
  }
}
