import { Logger } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';
import { lineasConIa } from './bandejas-ia';
import { ControladorBotonesIa, OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from './controlador-botones-ia';
import { ControladorFuncionesNativas, OPCIONES_FUNCIONES_NATIVAS, opcionesFuncionesNativas } from './funciones-nativas';
import { ControladorNumerosQr, OPCIONES_NUMEROS_QR, opcionesNumerosQr } from './numeros-qr';
import { ControladorNumerosOficiales, OPCIONES_NUMEROS_OFICIALES, opcionesNumerosOficiales } from './numeros-oficiales';
import { ControladorTomarConversacion } from './tomar-conversacion';

/**
 * las opciones del apagado general, del entorno del CRM. Una `CRM_INTERRUPTORES_IA` mal
 * escrita NO tumba el CRM (es producción): deja el interruptor general sin líneas y lo dice en el log.
 * solo tienen interruptor las bandejas con IA (`CRM_BANDEJAS_IA`, `bandejas-ia.ts`).
 */
export function opcionesBotonesIa(chatwoot: Configuracion['chatwoot'], entorno: NodeJS.ProcessEnv = process.env): OpcionesBotonesIa {
  const { bandejasIa, interruptores } = lineasConIa(entorno, new Logger('BotonesIa'));
  return {
    cuenta: chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null,
    lineas: interruptores,
    bandejasIa,
  };
}

/**
 * Lo que `app.module.ts` registra del frente .: «Números por QR» (`numeros-qr.ts`), apagado
 * por defecto (`CRM_NUMEROS_QR`); sus dependencias son opcionales y, sin OPCIONES_NUMEROS_QR, queda apagado.
 * quién ve las funciones nativas de Chatwoot fuera del contrato (`funciones-nativas.ts`, `CRM_CHATWOOT_TECNICOS`).
 * «Números oficiales (API de Meta)» (`numeros-oficiales.ts`), apagado por defecto (`CRM_NUMEROS_OFICIALES`).
 * «Tomar el control» sin quitarle la conversación a nadie (`tomar-conversacion.ts`).
 */
export const CONTROLADORES_BOTONES_IA = [ControladorBotonesIa, ControladorNumerosQr, ControladorNumerosOficiales, ControladorFuncionesNativas, ControladorTomarConversacion];

export const PROVEEDORES_BOTONES_IA = [
  { provide: OPCIONES_BOTONES_IA, inject: [Configuracion], useFactory: (c: Configuracion) => opcionesBotonesIa(c.chatwoot) },
  { provide: OPCIONES_NUMEROS_QR, inject: [Configuracion], useFactory: (c: Configuracion) => opcionesNumerosQr(c.chatwoot) },
  { provide: OPCIONES_NUMEROS_OFICIALES, inject: [Configuracion], useFactory: (c: Configuracion) => opcionesNumerosOficiales(c.chatwoot) },
  { provide: OPCIONES_FUNCIONES_NATIVAS, inject: [Configuracion], useFactory: (c: Configuracion) => opcionesFuncionesNativas(c.chatwoot) },
];
