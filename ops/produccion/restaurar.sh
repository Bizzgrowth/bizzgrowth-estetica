#!/usr/bin/env bash
# Restaura una copia hecha con respaldar.sh sobre la plataforma en marcha. DESTRUCTIVO: reemplaza el contenido
# de las bases. Pide confirmación escrita.
#
#   ops/produccion/restaurar.sh <copia.tar | copia.tar.enc> [CLAVE_ARCHIVO]
#
# Restaura crm, agente, evolution y chatwoot. No toca .env: si cambiaste de servidor, copia antes el .env de la
# copia (env.copia) a .env, o los datos cifrados no se podrán leer. Después: docker compose up -d --force-recreate
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$RAIZ"
copia="${1:?uso: restaurar.sh <copia.tar|copia.tar.enc> [archivo-con-la-contraseña]}"; clave="${2:-${CLAVE_ARCHIVO:-}}"
die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$copia" ] || die "no existe $copia"
trabajo="$(umask 077; mktemp -d "${TMPDIR:-/tmp}/crm-restaurar.XXXXXX")"; trap 'rm -rf "$trabajo"' EXIT
case "$copia" in
  *.enc) [ -r "$clave" ] || die "la copia está cifrada: pasa el archivo con la contraseña"
         openssl enc -d -aes-256-cbc -pbkdf2 -in "$copia" -out "$trabajo/copia.tar" -pass "file:$clave" ;;
  *) cp "$copia" "$trabajo/copia.tar" ;;
esac
tar -C "$trabajo" -xf "$trabajo/copia.tar"
dir="$(find "$trabajo" -mindepth 1 -maxdepth 1 -type d | head -1)"
echo "Se reemplazará el contenido de las bases crm, agente, evolution y chatwoot por el de $copia."
read -r -p "¿Seguir? [escribe RESTAURAR] " r; [ "$r" = RESTAURAR ] || die "cancelado"
DC=(docker compose --profile completo)
"${DC[@]}" stop api worker agente evolution-api chatwoot chatwoot-sidekiq 2>/dev/null || true
restaurar() { # SERVICIO USUARIO BASE ARCHIVO
  [ -f "$dir/$4" ] || { echo "  [salto] $4 no está en la copia"; return; }
  "${DC[@]}" exec -T "$1" pg_restore -U "$2" -d "$3" --clean --if-exists --no-owner --role="$2" < "$dir/$4" && echo "  [ok] $3"
}
restaurar postgres postgres crm crm.dump
restaurar postgres postgres agente agente.dump
restaurar postgres postgres evolution evolution.dump
restaurar chatwoot-postgres chatwoot chatwoot chatwoot.dump
echo "[ok] bases restauradas. Levanta de nuevo: docker compose --profile completo up -d"
aparte="$RAIZ/respaldos/extraido-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$aparte" && cp -r "$dir"/. "$aparte"/ && chmod -R go-rwx "$aparte"
echo "Los archivos de Chatwoot y las sesiones de Evolution (*.tar) y el .env de la copia quedaron en $aparte: no se restauran solos (README, «Restaurar»)."
