/**
 * Varias pruebas (los scripts de Chatwoot del backend y el despliegue del simulador de Meta) corren código Ruby contra un
 * Chatwoot falso, con el `ruby` del equipo. En un equipo sin ruby, `entornoConRuby` pone delante en el PATH
 * `ruby-en-docker/ruby`, que corre el de la imagen oficial: así esas pruebas corren igual en vez de fallar o saltarse.
 *
 * Solo si no hay `ruby` local y la imagen (RUBY_PRUEBAS_IMAGEN, ruby:3.4-alpine por defecto) ya está descargada; si no,
 * deja el entorno como estaba y lo dice. Nunca descarga la imagen: para tenerla, `docker pull ruby:3.4-alpine`.
 */
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CARPETA = join(dirname(fileURLToPath(import.meta.url)), 'ruby-en-docker');

/** El entorno para los procesos de pruebas: el mismo, con el ruby de docker delante si hace falta y se puede. */
export function entornoConRuby(entorno = process.env, avisar = (t) => process.stdout.write(`${t}\n`)) {
  if (spawnSync('ruby', ['-e', 'exit 0'], { env: entorno, stdio: 'ignore' }).status === 0) return entorno;
  const imagen = entorno.RUBY_PRUEBAS_IMAGEN || 'ruby:3.4-alpine';
  if (spawnSync('docker', ['image', 'inspect', imagen], { stdio: 'ignore' }).status !== 0) {
    avisar(`ℹ ruby: no hay ruby en este equipo ni la imagen ${imagen} en docker; las pruebas que corren Ruby no pueden pasar (docker pull ${imagen}).`);
    return entorno;
  }
  avisar(`ℹ ruby: no hay ruby en este equipo; las pruebas que lo usan corren el de la imagen ${imagen} (scripts/pruebas/ruby-en-docker).`);
  return { ...entorno, PATH: `${CARPETA}${delimiter}${entorno.PATH ?? ''}` };
}
