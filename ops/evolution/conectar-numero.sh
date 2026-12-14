#!/usr/bin/env bash
# Conecta un número de WhatsApp (la app del celular) como bandeja de Chatwoot a través de Evolution API.
# La bandeja nace sin agent bot y con las conversaciones abiertas: contestan personas. Para que la IA la
# atienda, corre después  ./ops/chatwoot/configurar.sh --bandeja <id>.
#
#   ops/evolution/conectar-numero.sh "Ventas"      crea la instancia y la bandeja «Ventas»; el QR llega a Chatwoot
#   ops/evolution/conectar-numero.sh --listar      instancias y su estado
#   ops/evolution/conectar-numero.sh --borrar <instancia>   desvincula el número y borra la instancia
#
# También puedes hacerlo desde el panel del CRM (Chatwoot › «Números por QR») cuando CRM_NUMEROS_QR está encendido.
# Para escanear: en el chat «init» de la bandeja nueva, Chatwoot muestra el QR; en el celular, WhatsApp › Dispositivos
# vinculados › Vincular un dispositivo.
#
# Requiere el perfil «completo» levantado y ops/chatwoot/configurar.sh ya corrido (usa CHATWOOT_TOKEN de .env).
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_ARCHIVO="${ENV_ARCHIVO:-$RAIZ/.env}"
die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$ENV_ARCHIVO" ] || die "falta $ENV_ARCHIVO"
leer() { local v; v="$(grep -E "^$1=" "$ENV_ARCHIVO" 2>/dev/null | tail -1 | cut -d= -f2- || true)"; v="${v%$'\r'}"; printf '%s' "$v"; }
CLAVE="$(leer AUTHENTICATION_API_KEY)"; TOKEN="$(leer CHATWOOT_TOKEN)"; CUENTA="$(leer CHATWOOT_CUENTA_ID)"
EVO="http://127.0.0.1:$(leer EVOLUTION_PUERTO)"; EVO="${EVO%:}"; [ "$EVO" != "http://127.0.0.1" ] || EVO="http://127.0.0.1:8080"
[ -n "$CLAVE" ] || die "falta AUTHENTICATION_API_KEY en .env"

llamar() { # llamar METODO RUTA [cuerpo-json] — la clave va por una cabecera leída de un archivo temporal, no por la línea de comandos
  local cab; cab="$(umask 077; mktemp)"; printf 'apikey: %s\n' "$CLAVE" > "$cab"
  if [ -n "${3:-}" ]; then
    curl -sS --max-time 60 -H "@$cab" -H 'Content-Type: application/json' -X "$1" "$EVO$2" -d "$3"
  else
    curl -sS --max-time 60 -H "@$cab" -X "$1" "$EVO$2"
  fi
  local rc=$?; rm -f "$cab"; return $rc
}

case "${1:-}" in
  ""|-h|--help) sed -n '2,15p' "$0"; exit 0 ;;
  --listar) llamar GET /instance/fetchInstances | python3 -c 'import sys,json
for i in json.load(sys.stdin): print(i.get("name"), i.get("connectionStatus"), i.get("ownerJid") or "-")' ;;
  --borrar)
    inst="${2:?uso: --borrar <instancia>}"
    [[ "$inst" =~ ^[A-Za-z0-9_-]+$ ]] || die "nombre de instancia no válido"
    read -r -p "Se desvincula el número y se borra la instancia «$inst» (la bandeja y su historial en Chatwoot se quedan). ¿Seguir? [escribe SI] " r
    [ "$r" = SI ] || die "cancelado"
    llamar DELETE "/instance/logout/$inst" >/dev/null || true
    llamar DELETE "/instance/delete/$inst"; echo ;;
  *)
    nombre="$1"
    [ -n "$TOKEN" ] && [ -n "$CUENTA" ] || die "falta CHATWOOT_TOKEN: corre ./ops/chatwoot/configurar.sh primero"
    [[ "$nombre" =~ ^[^\"\\]{1,60}$ ]] || die "el nombre no puede tener comillas ni barras invertidas (máximo 60 caracteres)"
    inst="qr-$(openssl rand -hex 8)"
    org="$(leer NEGOCIO_NOMBRE)"; org="${org//[\"\\]/}"
    cuerpo="$(printf '{"instanceName":"%s","integration":"WHATSAPP-BAILEYS","qrcode":true,"groupsIgnore":true,"rejectCall":false,"alwaysOnline":false,"readMessages":false,"readStatus":false,"syncFullHistory":false,"chatwootAccountId":"%s","chatwootToken":"%s","chatwootUrl":"http://chatwoot:3000","chatwootSignMsg":false,"chatwootReopenConversation":true,"chatwootConversationPending":false,"chatwootImportContacts":false,"chatwootImportMessages":false,"chatwootNameInbox":"%s","chatwootAutoCreate":true,"chatwootOrganization":"%s","chatwootMergeBrazilContacts":false}' "$inst" "$CUENTA" "$TOKEN" "$nombre" "${org:-Bizzgrowth CRM}")"
    respuesta="$(llamar POST /instance/create "$cuerpo")" || die "Evolution no responde en $EVO (¿perfil completo levantado?)"
    case "$respuesta" in *'"instance"'*|*instanceName*) ;; *) die "Evolution no creó la instancia: ${respuesta:0:300}" ;; esac
    echo "[ok] instancia $inst creada. En unos segundos aparece la bandeja «$nombre» en Chatwoot; abre su chat «init» y escanea el QR."
    echo "     Después: ./ops/chatwoot/configurar.sh --bandeja \"$nombre\"  si quieres que la IA la atienda." ;;
esac
