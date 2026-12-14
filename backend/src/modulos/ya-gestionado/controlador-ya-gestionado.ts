import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { CasosYaGestionado } from './casos-ya-gestionado';

type Peticion = { contexto: Contexto };

/**
 * `/api/exclusiones/ya-gestionado`. Del módulo
 * Campañas, `campana:leer` (080: ADMIN y SUPERVISOR de negocio y la plataforma
 * admin/owner): ver, buscar a quién marcar, marcar a mano, revertir y exportar.
 */
@Controller('exclusiones/ya-gestionado')
export class ControladorYaGestionado {
  constructor(@Inject(CasosYaGestionado) private readonly casos: CasosYaGestionado) {}

  /** La lista, con filtro (`?estado=vigente|revertida`, `?origen=automatico|manual`, `?tipo=lead|cliente`, `?cursor`, `?limite`). */
  @Get()
  @Permiso('campana:leer')
  listar(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.listar(p.contexto, consulta ?? {});
  }

  /** Leads y clientes con ese teléfono (`?telefono=`), para marcar a mano. */
  @Get('candidatos')
  @Permiso('campana:leer')
  candidatos(@Req() p: Peticion, @Query() consulta: Record<string, unknown>) {
    return this.casos.candidatos(p.contexto, consulta ?? {});
  }

  /** Marcar a mano: `{ tipo: 'lead' | 'cliente', id, justificacion }` (5–300). */
  @Post('marcar')
  @Permiso('campana:administrar')
  marcar(@Req() p: Peticion, @Body() cuerpo: unknown) {
    return this.casos.marcar(p.contexto, cuerpo);
  }

  /** Sacar de la lista: `{ justificacion }` (5–300). */
  @Post(':id/revertir')
  @HttpCode(200)
  @Permiso('campana:administrar')
  revertir(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.revertir(p.contexto, id, cuerpo);
  }

  /**
   * El CSV con los hashes de las vigentes y su SHA-256; queda registrado y auditado. Es una consulta (`@SoloLee`):
   * va con ver el módulo, también para Auditoría. Lleva hashes, no teléfonos ni nombres.
   */
  @Post('exportar')
  @HttpCode(200)
  @SoloLee()
  @Permiso('campana:leer')
  exportar(@Req() p: Peticion) {
    return this.casos.exportar(p.contexto);
  }
}
