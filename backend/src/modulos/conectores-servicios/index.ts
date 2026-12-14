import type { Provider } from '@nestjs/common';
import { AlmacenConectores } from './almacen-conectores';
import { OPCIONES_CONECTORES, type OpcionesConectores } from './casos-conectores';
import { AvisosMarketing } from './avisos-marketing';
import { CasosAvisosPlataforma } from './avisos-plataforma';
import { CasosCopiaExterna } from './copia-externa';
import {
  ControladorAvisosMarketing,
  ControladorAvisosPlataforma,
  ControladorConectores,
  ControladorCopiaExterna,
  ControladorInternoRespaldo,
  GuardiaRespaldo,
} from './controlador-conectores';

/**
 * Lo que `app.module.ts` registra de los conectores: las rutas del panel (también los avisos de la
 * plataforma, 162, y los de marketing, 168), la ruta interna del respaldo (con la cola de correos a marketing),
 * Usa `BaseDatos`,
 * `Cifrador`, `Auditor` y `CasosMfa`, que ya registra `app.module.ts`.
 */
export const CONTROLADORES_CONECTORES = [
  ControladorConectores,
  ControladorCopiaExterna,
  ControladorAvisosPlataforma,
  ControladorAvisosMarketing,
  ControladorInternoRespaldo,
];

export const PROVEEDORES_CONECTORES: Provider[] = [
  AlmacenConectores,
  CasosCopiaExterna,
  CasosAvisosPlataforma,
  AvisosMarketing,
  GuardiaRespaldo,
  { provide: OPCIONES_CONECTORES, useValue: { entorno: process.env } satisfies OpcionesConectores },
  { provide: 'ENTORNO_GUARDIA_RESPALDO', useValue: process.env },
];
