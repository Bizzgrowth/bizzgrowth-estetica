import { crearLectorPlantillasBandeja, LECTOR_PLANTILLAS_BANDEJA } from '../../integraciones/chatwoot-plantillas';
import { CLIENTE_META_PLANTILLAS, crearClienteMetaPlantillas } from '../../integraciones/meta-plantillas';
import { CasosPlantillasWhatsapp, NOMBRES_LINEA_PLANTILLAS } from './casos-plantillas-whatsapp';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { ControladorPlantillasWhatsapp } from './controlador-plantillas-whatsapp';

/**
 * Lo que `app.module.ts` registra de las plantillas de WhatsApp.
 * El cliente de Meta existe solo si están las tres variables de
 * `integraciones/meta-plantillas.ts`; aun así, no llama a Meta mientras
 * `MEJORAS_PLANTILLAS_META` no valga `1`.
 *
 * el lector de la bandeja de Chatwoot existe solo con Chatwoot
 * configurado y `CRM_ENVIO_CAMPANAS_BANDEJA`; solo hace GET y no enciende el
 * envío (`integraciones/chatwoot-plantillas.ts`).
 */
export const CONTROLADORES_PLANTILLAS_WHATSAPP = [ControladorPlantillasWhatsapp];

export const PROVEEDORES_PLANTILLAS_WHATSAPP = [
  { provide: CLIENTE_META_PLANTILLAS, useFactory: () => crearClienteMetaPlantillas() },
  { provide: LECTOR_PLANTILLAS_BANDEJA, useFactory: () => crearLectorPlantillasBandeja() },
  // QA: el nombre de cada línea, de la foto de Chatwoot del CRM (solo lectura).
  { provide: NOMBRES_LINEA_PLANTILLAS, useExisting: SincronizadorChatwoot },
  CasosPlantillasWhatsapp,
];
