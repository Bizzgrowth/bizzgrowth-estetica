import 'reflect-metadata';
import { crearAplicacion } from './aplicacion';
import { Configuracion } from './configuracion';

async function main(): Promise<void> {
  const conf = new Configuracion(process.env);
  const app = await crearAplicacion(conf);
  console.log(
    `[sistema] meta-simulador: Graph en :${app.puertoGraph} (solo red interna), página en :${app.puertoPagina}; ` +
      `webhooks → ${conf.urlWebhook}; TTL ${conf.ttlHoras} h. SIMULADOR — datos ficticios; nunca llama a Meta.`,
  );
  let cerrando = false;
  const salir = (senal: string) => {
    if (cerrando) return;
    cerrando = true;
    console.log(`[sistema] ${senal}: guardando estado y cerrando`);
    void app.cerrar().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => salir('SIGTERM'));
  process.on('SIGINT', () => salir('SIGINT'));
}

main().catch((error: Error) => {
  // Sin la configuración completa no arranca: mejor caído que firmando con otro secreto.
  console.error(`[sistema] no arranca: ${error.message}`);
  process.exit(1);
});
