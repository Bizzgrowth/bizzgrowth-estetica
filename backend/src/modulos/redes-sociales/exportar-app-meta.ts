import 'reflect-metadata';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import { AlmacenAppMeta, lineasParaChatwoot } from './app-meta';

/**
 * lo que la tarea del servidor carga en Chatwoot. Corre DENTRO del contenedor del CRM, que ya
 * tiene la base y la llave de cifrado:
 *
 *   docker exec crm-negocio-api node dist/backend/src/modulos/redes-sociales/exportar-app-meta.js
 *
 * Escribe en la salida estándar las líneas CLAVE=valor de `lineasParaChatwoot` (o `SIN_APP=1`) y nada más: la salida va
 * por una tubería a `chatwoot/configurar-meta.sh --desde-crm`, que la pasa por stdin a `rails runner` sin escribirla en
 * disco ni en la línea de órdenes. Los errores van a stderr sin ningún valor. Sale con 1 si no puede leer la base.
 */
async function principal(): Promise<number> {
  const configuracion = new Configuracion();
  const db = new BaseDatos(configuracion);
  try {
    const almacen = new AlmacenAppMeta(db, new Cifrador(configuracion));
    process.stdout.write(lineasParaChatwoot(await almacen.leerDeLaBase()));
    return 0;
  } catch (e) {
    process.stderr.write(`No se pudo leer la aplicación de Meta del CRM: ${String((e as Error)?.message ?? e).slice(0, 160)}\n`);
    return 1;
  } finally {
    await db.pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  principal().then(
    (codigo) => process.exit(codigo),
    () => process.exit(1),
  );
}
