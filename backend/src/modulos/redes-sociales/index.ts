import { AlmacenAppMeta } from './app-meta';
import { CasosRedes, ENTORNO_REDES, PUERTO_GRAPH } from './casos-redes';
import { ClienteGraph } from './cliente-graph';
import { ControladorRedes, ControladorWebhookMeta } from './controladores-redes';
import { configMeta } from './entorno-redes';
import { AlmacenPaginaMeta } from './pagina-meta';

/**
 * Lo que `app.module.ts` registra de «Instagram y Facebook». `CasosRedes` usa `BaseDatos`,
 * `Auditor`, `SelladorBusqueda`, `Cifrador`, `Configuracion` y `SincronizadorChatwoot`, que ya registra `app.module.ts`.
 * Sin interruptor propio: sin el permiso nadie entra; los avisos de Meta los apaga `CRM_REDES_COMENTARIOS` (por defecto
 * apagado) y sin `CRM_META_APP_SECRETO` el receptor responde 503.
 */
export const CONTROLADORES_REDES = [ControladorRedes, ControladorWebhookMeta];

export const PROVEEDORES_REDES = [
  CasosRedes,
  // la página que conecta el negocio en «Conexiones» (clave cifrada); manda sobre las variables del `.env`.
  AlmacenPaginaMeta,
  // la aplicación de Meta que pega el negocio en «Conexiones» (clave cifrada); manda sobre las variables del `.env`.
  AlmacenAppMeta,
  // cada respuesta sale con la clave de la página dueña del comentario (o la primera, si no se sabe).
  {
    provide: PUERTO_GRAPH,
    inject: [AlmacenPaginaMeta, AlmacenAppMeta],
    useFactory: (pagina: AlmacenPaginaMeta, app: AlmacenAppMeta) =>
      new ClienteGraph((cuentaRed) => configMeta(process.env, pagina.deCuentaRed(cuentaRed) ?? pagina.actual(), app.actual())),
  },
  { provide: ENTORNO_REDES, useValue: process.env },
];
