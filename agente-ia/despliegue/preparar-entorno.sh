#!/usr/bin/env bash
# Prepara los secretos del agente-ia EN EL SERVIDOR (ADR-018). Idempotente:
# lo que ya existe no se toca ni se rota. No imprime ningún valor.
#
#  · /opt/agente-ia/.env — contraseñas propias de su PostgreSQL y Redis;
#    token y secreto del agent bot, leídos de la base de Chatwoot; URLs
#    internas de Chatwoot y del CRM; token de servicio.
#  · /opt/crm-negocio/.env — recibe el MISMO token de servicio
#    (AGENTE_TOKEN_SERVICIO) para que el CRM acepte al agente. Hay que
#    recrear crm-api después para que lo lea (desplegar.sh crm lo hace).
# /opt/llm-gateway/.env — clave maestra del gateway LiteLLM, la
#    MISMA que LLM_CLAVE en el .env del agente: si difieren, el script falla
#    (el gateway respondería 401 y todo acabaría en llm_error sin más aviso).
#    La de DeepSeek (DEEPSEEK_API_KEY) no se genera ni se copia: la escribe
#    una persona a mano, NUEVA. La del CRM (LLM_API_KEY) quedó expuesta en el
# historial de git y se revoca: si la del gateway es esa, el script
#    falla. Se compara con la del CRM (sin comillas) y, además, con el sha256
#    de la clave expuesta guardado aquí, para que la guarda siga valiendo
#    cuando LLM_API_KEY se retire del CRM.
# IA28: un solo modo; el agente siempre responde con el modelo
#    (LLM_URL y LLM_CLAVE, que se escriben aquí).
#
# Las rutas se pueden cambiar por entorno (ENV_AGENTE, ENV_CRM, ENV_LLM) solo
# para probar el script con archivos falsos (test/despliegue.test.ts).
set -euo pipefail
umask 077
ENV_AGENTE="${ENV_AGENTE:-/opt/agente-ia/.env}"
ENV_CRM="${ENV_CRM:-/opt/crm-negocio/.env}"
ENV_LLM="${ENV_LLM:-/opt/llm-gateway/.env}"
mkdir -p "$(dirname "$ENV_AGENTE")"

# El valor de una clave, sin las comillas que admite un .env de compose
# (CLAVE="valor" o CLAVE='valor'): con ellas, dos valores iguales parecerían
# distintos y la comparación de fallaría en silencio.
leer() {
  local valor
  valor="$(grep -E "^$1=" "$2" 2>/dev/null | tail -1 | cut -d= -f2- || true)"
  valor="${valor%$'\r'}"
  case "$valor" in
    \"*\") valor="${valor#\"}"; valor="${valor%\"}" ;;
    \'*\') valor="${valor#\'}"; valor="${valor%\'}" ;;
  esac
  printf '%s' "$valor"
}
# sha256 de un valor, sin imprimirlo (openssl ya es requisito del script).
huella() { printf '%s' "$1" | openssl dgst -sha256 | awk '{print $NF}'; }
# sha256 de la clave de DeepSeek expuesta en el historial de git (commit
#;, prefijo 92c7122c9c0c40fc medido). No es la
# clave: no se puede recuperar de aquí. CLAVES_EXPUESTAS_SHA256_EXTRA añade
# otras huellas (separadas por espacios), solo para las pruebas.
EXPUESTAS_SHA256="92c7122c9c0c40fc739e01749e287abd705e6ee9d6aee2b18eacef6744595515 ${CLAVES_EXPUESTAS_SHA256_EXTRA:-}"
poner() { # poner CLAVE valor archivo — solo si la clave no existe
  grep -qE "^$1=" "$3" 2>/dev/null && { echo "  [=] $1 ya estaba en $3"; return; }
  printf '%s=%s\n' "$1" "$2" >> "$3"; echo "  [+] $1 en $3"
}

test -f "$ENV_CRM" || { echo "ERROR: falta $ENV_CRM" >&2; exit 1; }
touch "$ENV_AGENTE"; chmod 600 "$ENV_AGENTE"

# Token de servicio: uno solo para los dos lados.
token="$(leer AGENTE_TOKEN_SERVICIO "$ENV_CRM")"
[ -n "$token" ] || token="$(leer AGENTE_TOKEN_SERVICIO "$ENV_AGENTE")"
[ -n "$token" ] || token="$(openssl rand -hex 32)"
poner AGENTE_TOKEN_SERVICIO "$token" "$ENV_CRM"
poner AGENTE_TOKEN_SERVICIO "$token" "$ENV_AGENTE"

poner POSTGRES_PASSWORD "$(openssl rand -hex 24)" "$ENV_AGENTE"
poner REDIS_PASSWORD "$(openssl rand -hex 24)" "$ENV_AGENTE"
# clave AES-256-GCM de la carga de la cola de turnos (texto, teléfono y
# nombre del cliente). Se genera una sola vez; cambiarla deja ilegibles los
# trabajos que estén en la cola en ese momento.
poner AGENTE_CLAVE_COLA "$(openssl rand -hex 32)" "$ENV_AGENTE"
poner CHATWOOT_URL "http://chatwoot:3000" "$ENV_AGENTE"
poner CHATWOOT_CUENTA_ID "$(leer CHATWOOT_CUENTA_ID "$ENV_CRM")" "$ENV_AGENTE"
poner CRM_URL "http://crm-api:4000/api/interno/agente" "$ENV_AGENTE"
poner TURNOS_RETENCION_DIAS "90" "$ENV_AGENTE"

# Modelo: una sola clave maestra para el gateway y el agente. LiteLLM
# exige el prefijo «sk-» (docs.litellm.ai/docs/proxy/virtual_keys).
mkdir -p "$(dirname "$ENV_LLM")"
touch "$ENV_LLM"; chmod 600 "$ENV_LLM"
maestra="$(leer LITELLM_MASTER_KEY "$ENV_LLM")"
[ -n "$maestra" ] || maestra="$(leer LLM_CLAVE "$ENV_AGENTE")"
[ -n "$maestra" ] || maestra="sk-$(openssl rand -hex 32)"
poner LITELLM_MASTER_KEY "$maestra" "$ENV_LLM"
poner LLM_CLAVE "$maestra" "$ENV_AGENTE"
poner LLM_URL "http://llm-gateway:4000" "$ENV_AGENTE"
# Las dos copias de la clave maestra, comparadas sin imprimirlas. `poner` no
# reescribe una clave que ya existe, ni vacía: por eso se comprueba después.
maestra_llm="$(leer LITELLM_MASTER_KEY "$ENV_LLM")"
maestra_agente="$(leer LLM_CLAVE "$ENV_AGENTE")"
if [ -z "$maestra_llm" ] || [ "$maestra_llm" != "$maestra_agente" ]; then
  echo "ERROR: LITELLM_MASTER_KEY ($ENV_LLM) y LLM_CLAVE ($ENV_AGENTE) están vacías o no coinciden: el gateway respondería 401 al agente. Igualarlas a mano (no se imprimen)." >&2
  exit 1
fi
unset maestra maestra_llm maestra_agente
# Clave de DeepSeek: nunca la del CRM, que quedó expuesta en el
# historial de git y se revoca. Se compara sin imprimirla: con la del CRM, si
# sigue ahí, y con la huella de la expuesta, que vale aunque ya no esté.
deepseek="$(leer DEEPSEEK_API_KEY "$ENV_LLM")"
del_crm="$(leer LLM_API_KEY "$ENV_CRM")"
expuesta=no
if [ -n "$deepseek" ]; then
  [ -n "$del_crm" ] && [ "$deepseek" = "$del_crm" ] && expuesta=si
  huella_deepseek="$(huella "$deepseek")"
  for h in $EXPUESTAS_SHA256; do [ "$huella_deepseek" = "$h" ] && expuesta=si; done
  unset huella_deepseek
fi
if [ -z "$deepseek" ]; then
  echo "  [!] falta DEEPSEEK_API_KEY en $ENV_LLM: escribir a mano una clave NUEVA de DeepSeek directamente en ese archivo (no la del CRM, expuesta). No se genera ni se imprime."
elif [ "$expuesta" = si ]; then
  unset deepseek del_crm
  echo "ERROR: la clave de DeepSeek del gateway es la expuesta del CRM: rótala en DeepSeek" >&2
  exit 1
fi
unset deepseek del_crm expuesta

# Notas de voz con ElevenLabs: APAGADAS hasta encenderlas a mano
# (AGENTE_VOZ=produccion). La clave (ELEVENLABS_API_KEY) y la voz
# (ELEVENLABS_VOICE_ID) no se generan: las escribe una persona en el .env del
# agente. Sin las dos, el agente arranca con la voz apagada (solo texto).
poner AGENTE_VOZ "apagado" "$ENV_AGENTE"
for v in ELEVENLABS_API_KEY ELEVENLABS_VOICE_ID; do
  [ -n "$(leer "$v" "$ENV_AGENTE")" ] || echo "  [!] falta $v en $ENV_AGENTE: sin ella las notas de voz siguen apagadas (escribirla a mano; no se imprime)."
done

# Token del agent bot: Chatwoot lo guarda en claro en access_tokens.
bot="$(docker exec chatwoot-negocio-postgres psql -U chatwoot -d chatwoot -Atc "select count(*) from agent_bots")"
[ "$bot" = "1" ] || { echo "ERROR: se esperaba exactamente un agent bot en Chatwoot y hay $bot" >&2; exit 1; }
poner CHATWOOT_BOT_TOKEN "$(docker exec chatwoot-negocio-postgres psql -U chatwoot -d chatwoot -Atc \
  "select t.token from access_tokens t join agent_bots b on t.owner_type = 'AgentBot' and t.owner_id = b.id limit 1")" "$ENV_AGENTE"
# El secreto del bot NO se lee de la base: Chatwoot lo guarda cifrado (ver
# rotar-secreto-bot.sh). Si falta, se genera uno nuevo y se le da a Chatwoot.
grep -q '^CHATWOOT_BOT_SECRETO=' "$ENV_AGENTE" || "$(dirname "$0")/rotar-secreto-bot.sh"

# Comprobación sin revelar valores: ninguna clave vacía.
vacias="$(awk -F= 'NF && $2=="" {print $1}' "$ENV_AGENTE")"
[ -z "$vacias" ] || { echo "ERROR: claves vacías en $ENV_AGENTE: $vacias" >&2; exit 1; }
echo "[ok] $(grep -c '=' "$ENV_AGENTE") claves en $ENV_AGENTE (600)"
