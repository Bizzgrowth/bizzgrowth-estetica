#!/usr/bin/env bash
# Dentro del contenedor de `scripts/probar-linux.mjs` (usuario node, imagen scripts/pruebas-linux.Dockerfile).
#
# 1. Copia el árbol del repo, montado de solo lectura en /host, a /home/node/repo. La lista llega por stdin: registros
#    «<modo> <ruta>» terminados en NUL, con el modo que tiene cada archivo EN GIT (100755 o 100644; los archivos nuevos
#    sin versionar, 100644). Así los permisos son los de un checkout en Linux, como en el servidor, y no los que el
#    montaje de Windows inventa (todo 777). En el host no se escribe nada.
# 2. Instala las dependencias de agente-ia/ con `npm ci` en el volumen /cache, una vez por package-lock.json (los
#    node_modules del host, en Windows un junction, no sirven en Linux), y las enlaza.
# 3. Corre `node scripts/probar.mjs` con las variables PRUEBAS_* que le pasa el host.
set -euo pipefail

HOST=/host
REPO=/home/node/repo

lista=$(mktemp)
ejecutables=$(mktemp)
trap 'rm -f "$lista" "$ejecutables"' EXIT

while IFS= read -r -d '' registro; do
  modo=${registro%% *}
  ruta=${registro#* }
  # Borrado en el disco pero aún en el índice: no se copia.
  [ -e "$HOST/$ruta" ] || continue
  printf '%s\0' "$ruta" >>"$lista"
  if [ "$modo" = 100755 ]; then printf '%s\0' "$ruta" >>"$ejecutables"; fi
done

[ -s "$lista" ] || { echo "ERROR: la lista de archivos llegó vacía" >&2; exit 2; }

rm -rf "$REPO"
mkdir -p "$REPO"
tar -C "$HOST" --null -T "$lista" -cf - | tar -C "$REPO" --no-same-owner --no-same-permissions -xf -
find "$REPO" -type d -exec chmod 755 {} +
find "$REPO" -type f -exec chmod 644 {} +
(cd "$REPO" && xargs -0 -r chmod 755 <"$ejecutables")
echo "ℹ linux: $(tr -cd '\0' <"$lista" | wc -c) archivos copiados ($(tr -cd '\0' <"$ejecutables" | wc -c) ejecutables según git)"

cd "$REPO/agente-ia"
huella=$(sha256sum package-lock.json | cut -c1-16)
modulos="/cache/modulos-$huella"
(
  flock 9
  if [ ! -f "$modulos/.listo" ]; then
    echo "ℹ linux: npm ci (primera vez con este package-lock.json)"
    rm -rf "$modulos"
    mkdir -p "$modulos"
    cp package.json package-lock.json "$modulos/"
    (cd "$modulos" && npm ci --no-audit --no-fund --loglevel=error --cache /cache/npm >/dev/null)
    touch "$modulos/.listo"
  fi
) 9>/cache/.cerrojo
ln -s "$modulos/node_modules" node_modules

exec node scripts/probar.mjs
