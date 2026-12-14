#!/usr/bin/env bash
# Conecta Chatwoot con el CRM y el agente de IA, y escribe lo necesario en .env. Idempotente.
#
#   ./ops/chatwoot/configurar.sh                 crea la cuenta, el administrador, la bandeja por defecto,
#                                                el agent bot, los equipos, las etiquetas, los usuarios
#                                                técnicos, el webhook hacia el CRM y las pestañas del panel
#   ./ops/chatwoot/configurar.sh --bandeja 3     usa la bandeja 3 (id o nombre exacto) en lugar de la
#                                                por defecto: úsalo cuando ya conectaste un WhatsApp real
#   ./ops/chatwoot/configurar.sh --sin-reiniciar no recrea api, worker ni agente al terminar
#
# Qué deja en .env (los tokens nunca se imprimen): CHATWOOT_INBOX_ID, CHATWOOT_TOKEN, CHATWOOT_TOKEN_ENVIO,
# CHATWOOT_TOKEN_LECTURA, CHATWOOT_USUARIOS_TECNICOS, CHATWOOT_EQUIPO_*, CHATWOOT_BOT_TOKEN, AGENTE_BANDEJAS,
# CRM_BANDEJAS_IA, CHATWOOT_BANDEJAS_CRM, CRM_CHATWOOT_WEBHOOK_SECRETO, EVOLUTION_CHATWOOT_TOKEN y
# CRM_CHATWOOT_TECNICOS. El resto del cableado (URLs internas, claves compartidas) ya lo trae docker-compose.yml.
#
# Requiere el perfil «completo» levantado (chatwoot, chatwoot-sidekiq y, para leer las etiquetas del agente,
# la imagen del agente construida).
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$RAIZ"
ENV_ARCHIVO="${ENV_ARCHIVO:-$RAIZ/.env}"
DC=(docker compose --profile completo)
bandeja=""; reiniciar=1
while [ $# -gt 0 ]; do
  case "$1" in
    --bandeja) bandeja="${2:?--bandeja necesita un id o un nombre}"; shift ;;
    --sin-reiniciar) reiniciar=0 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "uso: $0 [--bandeja <id|nombre>] [--sin-reiniciar]" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$ENV_ARCHIVO" ] || die "falta $ENV_ARCHIVO: corre ./instalar.sh primero"

leer() { # leer CLAVE — el valor en .env, sin comillas
  local v; v="$(grep -E "^$1=" "$ENV_ARCHIVO" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  v="${v%$'\r'}"; v="${v#\"}"; v="${v%\"}"; printf '%s' "$v"
}
fijar() { # fijar CLAVE valor — crea o reemplaza la línea sin tocar el resto (mismo inodo y permisos)
  local tmp
  if grep -q "^$1=" "$ENV_ARCHIVO"; then
    tmp="$(umask 077; mktemp "$ENV_ARCHIVO.XXXXXX")"
    CLAVE="$1" VALOR="$2" awk 'BEGIN { k = ENVIRON["CLAVE"]; v = ENVIRON["VALOR"] }
      index($0, k "=") == 1 { if (!hecho) print k "=" v; hecho = 1; next } { print }' "$ENV_ARCHIVO" > "$tmp"
    cat "$tmp" > "$ENV_ARCHIVO"; rm -f "$tmp"
  else
    if [ -s "$ENV_ARCHIVO" ] && [ -n "$(tail -c1 "$ENV_ARCHIVO")" ]; then printf '\n' >> "$ENV_ARCHIVO"; fi
    printf '%s=%s\n' "$1" "$2" >> "$ENV_ARCHIVO"
  fi
}
unir() { # unir "1,2" "3" — lista de ids sin repetidos
  printf '%s,%s' "$1" "$2" | tr ',' '\n' | grep -E '^[0-9]+$' | sort -un | paste -sd, -
}

for v in PANEL_URL CHATWOOT_ADMIN_EMAIL CHATWOOT_ADMIN_PASSWORD CHATWOOT_BOT_SECRETO; do
  [ -n "$(leer "$v")" ] || die "falta $v en $ENV_ARCHIVO"
done

echo "==> esperando a Chatwoot"
listo=0
for _ in $(seq 1 120); do
  if "${DC[@]}" exec -T chatwoot sh -c 'wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1 || curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1'; then listo=1; break; fi
  sleep 5
done
[ "$listo" = 1 ] || die "Chatwoot no responde (docker compose --profile completo logs chatwoot)"

echo "==> etiquetas del agente"
etiquetas="$("${DC[@]}" run --rm --no-deps -T --entrypoint node agente -e "console.log(JSON.stringify(require('./dist/agente-ia/src/turnos/decidir').ETIQUETAS_DEL_AGENTE))" 2>/dev/null | tail -1 || true)"
case "$etiquetas" in \[*\]) ;; *) echo "  [aviso] no se pudieron leer las etiquetas del agente (¿imagen sin construir?): se crean solo las básicas"; etiquetas="[]" ;; esac

echo "==> configurando Chatwoot (rails runner)"
export NEGOCIO_NOMBRE IDIOMA ADMIN_EMAIL ADMIN_NOMBRE ADMIN_PASSWORD BANDEJA BANDEJA_NOMBRE ZONA URL_AGENTE URL_CRM PANEL_URL BOT_SECRETO ETIQUETAS
NEGOCIO_NOMBRE="$(leer NEGOCIO_NOMBRE)"; IDIOMA="$(leer CHATWOOT_IDIOMA)"
ADMIN_EMAIL="$(leer CHATWOOT_ADMIN_EMAIL)"; ADMIN_NOMBRE="$(leer CHATWOOT_ADMIN_NOMBRE)"; ADMIN_PASSWORD="$(leer CHATWOOT_ADMIN_PASSWORD)"
BANDEJA="$bandeja"; BANDEJA_NOMBRE="$(leer CHATWOOT_BANDEJA_NOMBRE)"; ZONA="$(leer ZONA_HORARIA)"
URL_AGENTE="http://agente-ia:4100/webhooks/chatwoot"; URL_CRM="http://api:4000/api/webhooks/chatwoot-etiquetas"
PANEL_URL="$(leer PANEL_URL)"; BOT_SECRETO="$(leer CHATWOOT_BOT_SECRETO)"; ETIQUETAS="$etiquetas"
# Las variables viajan por el entorno del contenedor (sin valor en la línea de comandos).
if ! resultado="$("${DC[@]}" exec -T \
    -e NEGOCIO_NOMBRE -e IDIOMA -e ADMIN_EMAIL -e ADMIN_NOMBRE -e ADMIN_PASSWORD -e BANDEJA -e BANDEJA_NOMBRE -e ZONA \
    -e URL_AGENTE -e URL_CRM -e PANEL_URL -e BOT_SECRETO -e ETIQUETAS \
    chatwoot bundle exec rails runner - < "$RAIZ/ops/chatwoot/configurar.rb" 2>&1)"; then
  printf '%s\n' "$resultado" | grep -v '^SALIDA ' | tail -25 >&2
  die "la configuración de Chatwoot falló: no se escribió nada en $ENV_ARCHIVO"
fi
printf '%s\n' "$resultado" | grep -E '^  ' || true
valor() { { printf '%s\n' "$resultado" | grep "^SALIDA $1=" || true; } | tail -1 | cut -d= -f2-; }
for k in CHATWOOT_INBOX_ID CHATWOOT_BOT_TOKEN TOKEN_ADMIN TOKEN_ENVIO TOKEN_LECTURA CHATWOOT_USUARIOS_TECNICOS \
         CHATWOOT_EQUIPO_ESCALADO_ID CHATWOOT_EQUIPO_RECEPCION_ID CRM_CHATWOOT_WEBHOOK_SECRETO; do
  [ -n "$(valor "$k")" ] || die "Chatwoot no devolvió $k"
done

fijar CHATWOOT_CUENTA_ID "$(valor CHATWOOT_CUENTA_ID)"
fijar CHATWOOT_INBOX_ID "$(valor CHATWOOT_INBOX_ID)"
fijar CHATWOOT_TOKEN "$(valor TOKEN_ADMIN)"
fijar CHATWOOT_TOKEN_ENVIO "$(valor TOKEN_ENVIO)"
fijar CHATWOOT_TOKEN_LECTURA "$(valor TOKEN_LECTURA)"
fijar CHATWOOT_USUARIOS_TECNICOS "$(valor CHATWOOT_USUARIOS_TECNICOS)"
fijar CHATWOOT_EQUIPO_ESCALADO_ID "$(valor CHATWOOT_EQUIPO_ESCALADO_ID)"
fijar CHATWOOT_EQUIPO_RECEPCION_ID "$(valor CHATWOOT_EQUIPO_RECEPCION_ID)"
fijar CHATWOOT_BOT_TOKEN "$(valor CHATWOOT_BOT_TOKEN)"
fijar CRM_CHATWOOT_WEBHOOK_SECRETO "$(valor CRM_CHATWOOT_WEBHOOK_SECRETO)"
fijar EVOLUTION_CHATWOOT_TOKEN "$(valor TOKEN_ADMIN)"
[ -n "$(leer CRM_CHATWOOT_TECNICOS)" ] || fijar CRM_CHATWOOT_TECNICOS "$(valor CRM_CHATWOOT_TECNICOS)"
# Bandejas donde trabaja la IA y donde el CRM lee leads: se suman, no se pisan (puedes tener varias líneas).
ia="$(unir "$(leer AGENTE_BANDEJAS)" "$(valor BANDEJAS_IA)")"
fijar AGENTE_BANDEJAS "$ia"
fijar CRM_BANDEJAS_IA "$ia"
fijar CHATWOOT_BANDEJAS_CRM "$(unir "$(leer CHATWOOT_BANDEJAS_CRM)" "$(valor BANDEJAS_IA)")"
# Con Evolution en la plataforma, «Números por QR» aparece en Chatwoot para los administradores.
[ "$(leer CRM_NUMEROS_QR)" != "apagado" ] || fijar CRM_NUMEROS_QR encendido
chmod 600 "$ENV_ARCHIVO"
echo "[ok] tokens e ids escritos en $ENV_ARCHIVO (600, sin imprimir los tokens)"

if [ "$reiniciar" = 1 ]; then
  echo "==> recreando api, worker y agente para que lean el .env"
  "${DC[@]}" up -d --no-deps --force-recreate api worker agente
fi
echo
echo "Listo. Chatwoot: $(leer CHATWOOT_URL_PUBLICA) (usuario $(leer CHATWOOT_ADMIN_EMAIL); la contraseña está en CHATWOOT_ADMIN_PASSWORD de .env)."
echo "Para conectar un WhatsApp: ops/evolution/conectar-numero.sh \"<nombre>\" (QR) o añade una bandeja de WhatsApp Cloud en Chatwoot;"
echo "después corre  ./ops/chatwoot/configurar.sh --bandeja <id>  para que el agente y el CRM la usen."
