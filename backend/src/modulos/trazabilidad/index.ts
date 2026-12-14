/**
 * TRAZABILIDAD: historial de accesos (CRM y Chatwoot), contexto de las acciones delicadas y la
 * pestaña «Accesos». Lo que `app.module.ts` registra. La traza por petición vive en `nucleo/traza.ts`.
 */
import { CasosAccesos } from './casos-accesos';
import { ControladorAccesos, ControladorTrazaChatwoot } from './controladores-accesos';
import { RegistroAccesos } from './registro-accesos';
import { TrabajosAccesos } from './trabajos-accesos';

export const CONTROLADORES_TRAZABILIDAD = [ControladorAccesos, ControladorTrazaChatwoot];
export const PROVEEDORES_TRAZABILIDAD = [RegistroAccesos, CasosAccesos, TrabajosAccesos];
