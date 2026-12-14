#!/usr/bin/env bash
# Crea en Chatwoot una bandeja de WhatsApp Cloud que habla con el simulador de Meta (perfil «simulador»), para
# probar el CRM y el agente sin Meta y con datos ficticios. Idempotente.
#
#   docker compose --profile completo --profile simulador up -d --build
#   ./ops/chatwoot/configurar.sh                 # una vez
#   ./ops/simulador/crear-bandeja.sh [nombre]    # nombre por defecto: «WhatsApp simulado»
#
# Qué hace: pone WHATSAPP_CLOUD_BASE_URL=http://meta-simulador:4300 en .env y recrea Chatwoot (web y sidekiq) para que
# TODAS las bandejas de WhatsApp Cloud usen el simulador; crea la bandeja con el número ficticio y le conecta el agent bot.
# Para volver a Meta real: quita esa variable de .env y recrea chatwoot y chatwoot-sidekiq.
# Después:  ./ops/chatwoot/configurar.sh --bandeja "<nombre>"  para que el agente y el CRM la usen.
# La página del simulador (chat tipo WhatsApp): http://127.0.0.1:${SIMULADOR_PUERTO:-4301}, usuario «simulador».
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$RAIZ"
ENV_ARCHIVO="${ENV_ARCHIVO:-$RAIZ/.env}"
DC=(docker compose --profile completo --profile simulador)
die() { echo "ERROR: $*" >&2; exit 1; }
leer() { local v; v="$(grep -E "^$1=" "$ENV_ARCHIVO" 2>/dev/null | tail -1 | cut -d= -f2- || true)"; printf '%s' "${v%$'\r'}"; }
nombre="${1:-WhatsApp simulado}"
[[ "$nombre" =~ ^[^\'\\]{1,60}$ ]] || die "el nombre no puede tener comillas simples ni barras invertidas"
for v in SIMULADOR_APP_SECRET SIMULADOR_VERIFY_TOKEN CHATWOOT_CUENTA_ID; do [ -n "$(leer "$v")" ] || die "falta $v en .env"; done
url="http://meta-simulador:4300"
if ! grep -q '^WHATSAPP_CLOUD_BASE_URL=' "$ENV_ARCHIVO"; then
  [ -n "$(tail -c1 "$ENV_ARCHIVO")" ] && printf '\n' >> "$ENV_ARCHIVO"
  printf 'WHATSAPP_CLOUD_BASE_URL=%s\n' "$url" >> "$ENV_ARCHIVO"
elif [ "$(leer WHATSAPP_CLOUD_BASE_URL)" != "$url" ]; then
  die "WHATSAPP_CLOUD_BASE_URL ya existe en .env con otro valor: revísalo a mano"
fi
"${DC[@]}" up -d --force-recreate chatwoot chatwoot-sidekiq meta-simulador
for _ in $(seq 1 120); do "${DC[@]}" exec -T chatwoot sh -c 'wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1' && break; sleep 3; done

export CUENTA_ID="$(leer CHATWOOT_CUENTA_ID)" NOMBRE="$nombre" URL_SIM="$url"
export NUMERO="$(leer SIMULADOR_NUMERO)"; NUMERO="${NUMERO:-+15550100001}"
export PNID="$(leer SIMULADOR_PHONE_NUMBER_ID)"; PNID="${PNID:-990000000000001}"
export WABA="$(leer SIMULADOR_WABA_ID)"; WABA="${WABA:-990000000000002}"
export SECRETO="$(leer SIMULADOR_APP_SECRET)" VERIFY="$(leer SIMULADOR_VERIFY_TOKEN)"
"${DC[@]}" exec -T -e CUENTA_ID -e NOMBRE -e URL_SIM -e NUMERO -e PNID -e WABA -e SECRETO -e VERIFY chatwoot bundle exec rails runner - <<'RUBY'
raise "WHATSAPP_CLOUD_BASE_URL no apunta al simulador" unless ENV['WHATSAPP_CLOUD_BASE_URL'] == ENV['URL_SIM']
cuenta = Account.find(ENV['CUENTA_ID'].to_i)
otros = Channel::Whatsapp.where(provider: 'whatsapp_cloud').where.not(phone_number: ENV['NUMERO'])
raise "hay otras bandejas WhatsApp Cloud (#{otros.pluck(:phone_number).join(', ')}): el simulador las desviaría" if otros.exists?
config = { 'api_key' => '', 'phone_number_id' => ENV['PNID'], 'business_account_id' => ENV['WABA'],
           'app_secret' => ENV['SECRETO'], 'webhook_verify_token' => ENV['VERIFY'], 'simulador' => true }
canal = Channel::Whatsapp.find_by(phone_number: ENV['NUMERO'])
if canal.nil?
  canal = Channel::Whatsapp.new(account: cuenta, phone_number: ENV['NUMERO'], provider: 'whatsapp_cloud', provider_config: config)
  canal.define_singleton_method(:should_auto_setup_webhooks?) { false }
  canal.save!
  cuenta.inboxes.create!(name: ENV['NOMBRE'], channel: canal)
  puts "  [+] bandeja «#{ENV['NOMBRE']}» creada"
else
  raise 'ese número existe en Chatwoot y no es del simulador: no se toca' unless canal.provider_config['simulador'] == true
  canal.update!(provider_config: canal.provider_config.merge(config))
  puts '  [=] la bandeja del simulador ya existía'
end
bot = AgentBot.find_by(account_id: cuenta.id, name: 'Agente IA')
if bot
  enlace = AgentBotInbox.find_or_initialize_by(inbox_id: canal.reload.inbox.id)
  enlace.agent_bot = bot
  enlace.status = :active
  enlace.save!
  puts "  [ok] agent bot conectado a la bandeja #{canal.inbox.id}"
else
  puts '  [aviso] aún no hay agent bot: corre ops/chatwoot/configurar.sh --bandeja "<nombre>"'
end
RUBY
echo "[ok] bandeja lista. Chatea como cliente en http://127.0.0.1:$(leer SIMULADOR_PUERTO || true)"
