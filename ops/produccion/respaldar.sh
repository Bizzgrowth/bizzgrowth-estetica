#!/usr/bin/env bash
# Copia de seguridad de Bizzgrowth CRM: bases de datos (CRM, agente, Evolution, Chatwoot), archivos de Chatwoot,
# sesiones de Evolution y el .env (que lleva las claves de cifrado: sin él, los datos cifrados no se pueden leer).
#
#   ops/produccion/respaldar.sh               una copia ahora
#   ops/produccion/respaldar.sh --probar      comprueba la configuración y que los volcados se pueden leer
#
# Se configura con variables de entorno o con ops/produccion/respaldo.conf (formato CLAVE=valor):
#   DESTINO=/var/respaldos/crm       carpeta local (por defecto ./respaldos, fuera de git)
#   RETENCION_DIAS=14                cuántos días se conservan las copias locales
#   DESTINO_REMOTO=                  opcional: destino de rclone (p. ej. «nube:bucket/crm»; configúralo con `rclone config`)
#   CLAVE_ARCHIVO=                   opcional: archivo con una contraseña; si existe, la copia se cifra (AES-256) antes de salir
#   DOCKER_PROYECTO=bizzgrowth-crm   nombre del proyecto de compose (para los volúmenes)
# Programarlo (cada noche, 3:15):  15 3 * * *  cd /ruta/al/repo && ops/produccion/respaldar.sh >> respaldos/respaldo.log 2>&1
# Restaurar: ops/produccion/restaurar.sh
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$RAIZ"
CONF="${RESPALDO_CONF:-$RAIZ/ops/produccion/respaldo.conf}"
# shellcheck disable=SC1090
[ ! -f "$CONF" ] || { set -a; . "$CONF"; set +a; }
DESTINO="${DESTINO:-$RAIZ/respaldos}"; RETENCION_DIAS="${RETENCION_DIAS:-14}"; DESTINO_REMOTO="${DESTINO_REMOTO:-}"
CLAVE_ARCHIVO="${CLAVE_ARCHIVO:-}"; PROYECTO="${DOCKER_PROYECTO:-bizzgrowth-crm}"
DC=(docker compose --profile completo)
die() { echo "ERROR: $*" >&2; exit 1; }
[[ "$RETENCION_DIAS" =~ ^[0-9]+$ ]] || die "RETENCION_DIAS debe ser un número"
[ -z "$CLAVE_ARCHIVO" ] || [ -r "$CLAVE_ARCHIVO" ] || die "no se puede leer CLAVE_ARCHIVO"
[ -z "$DESTINO_REMOTO" ] || command -v rclone >/dev/null || die "DESTINO_REMOTO necesita rclone instalado"
probar=0; [ "${1:-}" != "--probar" ] || probar=1

sello="$(date +%Y%m%d-%H%M%S)"
trabajo="$(umask 077; mktemp -d "${TMPDIR:-/tmp}/crm-respaldo.XXXXXX")"
trap 'rm -rf "$trabajo"' EXIT
mkdir -p "$trabajo/$sello"; cd "$trabajo/$sello"

volcar() { # volcar SERVICIO USUARIO BASE ARCHIVO
  "${DC[@]}" exec -T "$1" pg_dump -U "$2" -Fc "$3" > "$4" || die "falló el volcado de $3"
  "${DC[@]}" exec -T "$1" pg_restore -l < "$4" >/dev/null || die "el volcado de $3 no se puede leer"
  echo "  [ok] base $3 ($(du -h "$4" | cut -f1))"
}
echo "==> bases de datos"
volcar postgres postgres crm crm.dump
volcar postgres postgres agente agente.dump
volcar postgres postgres evolution evolution.dump
if "${DC[@]}" ps --status running --services 2>/dev/null | grep -qx chatwoot-postgres; then volcar chatwoot-postgres chatwoot chatwoot chatwoot.dump; fi

echo "==> archivos"
for vol in chatwoot_storage evolution_instances; do
  if docker volume inspect "${PROYECTO}_$vol" >/dev/null 2>&1; then
    docker run --rm -v "${PROYECTO}_$vol:/d:ro" alpine tar -C /d -cf - . > "$vol.tar" && echo "  [ok] volumen $vol"
  fi
done
cp -p "$RAIZ/.env" env.copia && chmod 600 env.copia && echo "  [ok] .env"

[ "$probar" = 0 ] || { echo "[ok] la configuración y los volcados funcionan (no se guardó nada)"; exit 0; }

cd "$trabajo"
paquete="crm-$sello.tar"
tar -cf "$paquete" "$sello"
if [ -n "$CLAVE_ARCHIVO" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -salt -in "$paquete" -out "$paquete.enc" -pass "file:$CLAVE_ARCHIVO"
  rm -f "$paquete"; paquete="$paquete.enc"
else
  echo "[aviso] sin CLAVE_ARCHIVO: la copia lleva el .env y los datos en claro. Cífrala o guárdala en un lugar privado."
fi
mkdir -p "$DESTINO"; chmod 700 "$DESTINO"
mv "$paquete" "$DESTINO/"
echo "[ok] copia local: $DESTINO/$paquete ($(du -h "$DESTINO/$paquete" | cut -f1))"
if [ -n "$DESTINO_REMOTO" ]; then
  rclone copy "$DESTINO/$paquete" "$DESTINO_REMOTO" && echo "[ok] copia remota: $DESTINO_REMOTO/$paquete" || die "falló la copia remota (la local quedó guardada)"
fi
find "$DESTINO" -maxdepth 1 -name 'crm-*.tar*' -mtime "+$RETENCION_DIAS" -delete
echo "[ok] copias locales de más de $RETENCION_DIAS días eliminadas"
