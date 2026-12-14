import { GRAPH_URL } from '../chatwoot-botones/numeros-oficiales';
import { CACHE_CONEXIONES_MS, CasosConexiones, OPCIONES_CONEXIONES, origenPublico, type OpcionesConexiones } from './casos-conexiones';
import { ControladorConexiones } from './controlador-conexiones';

/**
 * Lo que `app.module.ts` registra de «Conexiones». `CasosConexiones` usa lo que ya registran
 * `app.module.ts` y los frentes de Chatwoot e Instagram y Facebook: `OPCIONES_BOTONES_IA` (la cuenta de Chatwoot y los
 * interruptores por línea), `OPCIONES_NUMEROS_OFICIALES`, `AlmacenPaginaMeta`, `Auditor`, `BaseDatos` y
 * `SincronizadorChatwoot`. Sin interruptor propio: sin el permiso nadie entra; agregar un número oficial sigue
 * dependiendo de `CRM_NUMEROS_OFICIALES`.
 */
export const CONTROLADORES_CONEXIONES = [ControladorConexiones];

export function opcionesConexiones(entorno: NodeJS.ProcessEnv = process.env): OpcionesConexiones {
  return { graphUrl: GRAPH_URL, chatwootPublico: origenPublico(entorno.CRM_CHATWOOT_ORIGEN), entorno, cacheMs: CACHE_CONEXIONES_MS };
}

export const PROVEEDORES_CONEXIONES = [CasosConexiones, { provide: OPCIONES_CONEXIONES, useFactory: () => opcionesConexiones() }];
