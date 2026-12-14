import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { CasosEnvioCampanas } from './casos-envio-campanas';

type Peticion = { contexto: Contexto };

/**
 * `/api/envio-campanas`. Del módulo Campañas: ver el
 * interruptor, cómo va un envío, el presupuesto y las bajas, `campana:leer`;
 * pausar un envío y levantar una baja, `campana:administrar` (parar
 * nunca manda nada). Reanudarlo es `campana:enviar`, como el envío en sí
 * (`POST /api/campanas/:id/iniciar-envio`): Gestión y Supervisión (111).
 */
@Controller('envio-campanas')
export class ControladorEnvioCampanas {
  constructor(@Inject(CasosEnvioCampanas) private readonly casos: CasosEnvioCampanas) {}

  /** ¿Está encendido `CRM_ENVIO_CAMPANAS`, configurado, y con qué tope, lote y ritmo? */
  @Get('estado')
  @Permiso('campana:leer')
  estado() {
    return this.casos.estado();
  }

  @Get('campanas/:id')
  @Permiso('campana:leer')
  detalle(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.detalle(p.contexto, id);
  }

  /** Kill switch por campaña. `{ motivo? }`. */
  @Post('campanas/:id/detener')
  @Permiso('campana:administrar')
  detener(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.detener(p.contexto, id, cuerpo);
  }

  /** Reanudar es volver a dejar salir lo pendiente: como enviar (`campana:enviar`). */
  @Post('campanas/:id/reanudar')
  @Permiso('campana:enviar')
  reanudar(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.reanudar(p.contexto, id);
  }

  /** presupuesto de mensajería del mes, con alerta al 80 % y pausa al 100 %. */
  @Get('presupuesto')
  @Permiso('campana:leer')
  presupuesto(@Req() p: Peticion) {
    return this.casos.presupuesto(p.contexto);
  }

  /** bajas por WhatsApp (palabra clave) y la lista que se usa. */
  @Get('bajas')
  @Permiso('campana:leer')
  bajas(@Req() p: Peticion) {
    return this.casos.bajasDeLaCuenta(p.contexto);
  }

  /** levantar una baja, con motivo (`{ motivo }`, 5–300). Del módulo Campañas. */
  @Post('bajas/:id/levantar')
  @Permiso('campana:administrar')
  levantarBaja(@Req() p: Peticion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.casos.levantarBaja(p.contexto, id, cuerpo);
  }

  /** confirmar la baja tras revisar el mensaje. */
  @Post('bajas/:id/confirmar')
  @Permiso('campana:administrar')
  confirmarBaja(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.confirmarBaja(p.contexto, id);
  }

  /** el texto del mensaje de la baja (leído de Chatwoot). */
  @Get('bajas/:id/mensaje')
  @Permiso('campana:leer')
  mensajeDeBaja(@Req() p: Peticion, @Param('id') id: string) {
    return this.casos.mensajeDeBaja(p.contexto, id);
  }
}
