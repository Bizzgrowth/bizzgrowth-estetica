import type { Provider } from '@nestjs/common';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosCargaBase, FOTO_CHATWOOT_CARGA_BASE, OPCIONES_CARGA_BASE, type OpcionesCasosCargaBase } from './casos-carga-base';
import { ChatwootCargaBaseHttp, PUERTO_CHATWOOT_CARGA_BASE } from './chatwoot-carga-base';
import { ControladorCargaBase } from './controlador-carga-base';
import { configuracionCargaBase } from './reglas-carga-base';
import { TrabajoCargaBase } from './trabajo-carga-base';

/**
 * «Cargar base a Chatwoot». Con `CRM_CARGA_BASE` apagado (por defecto) la pantalla dice por qué y ni se
 * revisa nada contra Chatwoot ni se programa el trabajo: desplegarlo no cambia nada hasta encenderlo.
 */
export const PROVEEDORES_CARGA_BASE: Provider[] = [
  ChatwootCargaBaseHttp,
  { provide: PUERTO_CHATWOOT_CARGA_BASE, useExisting: ChatwootCargaBaseHttp },
  // Se relee en cada uso: el negocio la enciende en Campañas › Cargar base sin reiniciar nada (195).
  {
    provide: OPCIONES_CARGA_BASE,
    useFactory: (): OpcionesCasosCargaBase => ({
      get config() {
        return configuracionCargaBase(process.env);
      },
    }),
  },
  // Solo lectura: la foto de Chatwoot del CRM, para «ya en Chatwoot» al revisar.
  { provide: FOTO_CHATWOOT_CARGA_BASE, useExisting: SincronizadorChatwoot },
  CasosCargaBase,
  TrabajoCargaBase,
];

export const CONTROLADORES_CARGA_BASE = [ControladorCargaBase];
