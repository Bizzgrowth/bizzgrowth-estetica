import type { Provider } from '@nestjs/common';
import { CasosClavesApi, ENTORNO_CLAVES_API } from './casos-claves-api';
import { entornoClavesApiDesde } from './claves-api';
import { ClienteAgenteModelo } from './cliente-agente-modelo';
import { ControladorClavesApi } from './controlador-claves-api';
import { ProbadorClaves } from './probar-clave';
import { SaldosProveedores } from './saldos';

/**
 * Lo que `app.module.ts` registra de «Servicios y claves» (,
 * ). `CasosClavesApi` usa `CasosMfa`, `Auditor` y `BaseDatos`, que ya
 * registra `app.module.ts`. El entorno (`CRM_CLAVES_LLAVE_PUBLICA` y los
 * enlaces de pago) se lee una vez al arrancar: cambiarlo es recrear la API.
 */
export const CONTROLADORES_CLAVES_API = [ControladorClavesApi];

export const PROVEEDORES_CLAVES_API: Provider[] = [
  { provide: ENTORNO_CLAVES_API, useFactory: () => entornoClavesApiDesde(process.env) },
  // «Probar»: la clave pegada contra el proveedor y la puesta a través de la IA (`Configuracion` lo registra app.module.ts).
  ProbadorClaves,
  ClienteAgenteModelo,
  // El saldo y el umbral de aviso de cada proveedor (también los usan Conexiones y la ruta interna del monitoreo).
  SaldosProveedores,
  CasosClavesApi,
];
