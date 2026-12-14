import type { Provider } from '@nestjs/common';
import { ClienteGoogleAds } from './cliente-google-ads';
import { CasosConectorGoogleAds } from './conector-google-ads';
import { ControladorConectorGoogleAds } from './controlador-google-ads';
import { EjecutorGoogleAds } from './ejecutor-google-ads';

/**
 * Conversiones en Google Ads (Data Manager API): la fila de «Conexiones», el cliente de Google y el ejecutor que detecta
 * y envía. Usa `AlmacenConectores`, `BaseDatos`, `Auditor`, `CasosMfa`, `Cifrador`, `SelladorBusqueda`,
 * `ConsultaChatwoot`, `LectorMensajesChatwoot` y `SincronizadorChatwoot`, que ya registra `app.module.ts`. Apagado por
 * defecto: sin la fila encendida, completa y probada no envía nada.
 */
export const CONTROLADORES_GOOGLE_ADS = [ControladorConectorGoogleAds];
export const PROVEEDORES_GOOGLE_ADS: Provider[] = [ClienteGoogleAds, CasosConectorGoogleAds, EjecutorGoogleAds];
