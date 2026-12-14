import type { Provider } from '@nestjs/common';
import { CasosCargaClientes } from './casos-carga-clientes';
import { ControladorCargaClientes } from './controlador-carga-clientes';
import { TrabajoCargaClientes } from './trabajo-carga-clientes';

/** «Clientes › Cargar clientes»: revisar, cargar en segundo plano por lotes y ver el avance. */
export const PROVEEDORES_CARGA_CLIENTES: Provider[] = [CasosCargaClientes, TrabajoCargaClientes];

export const CONTROLADORES_CARGA_CLIENTES = [ControladorCargaClientes];
