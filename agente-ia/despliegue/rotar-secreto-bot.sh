#!/usr/bin/env bash
# Rota el secreto con el que Chatwoot firma los webhooks del agent bot y lo
# deja en /opt/agente-ia/.env. EN EL SERVIDOR. No imprime el secreto.
#
# Por qué rotar y no leer: Chatwoot guarda `agent_bots.secret` cifrado con
# ActiveRecord encryption (en la base es un JSON {"p":…}, medido el
# ). Leerlo con SQL da el texto cifrado, y firmar con eso no
# coincide nunca. Generarlo aquí y dárselo a Chatwoot por Rails evita tener
# que descifrar nada. Pasa por stdin, no por argumentos ni variables, para que
# no aparezca en la lista de procesos.
#
# Después recrea el contenedor agente-ia para que lea el secreto nuevo.
set -euo pipefail
umask 077
ENV_AGENTE=/opt/agente-ia/.env
nuevo="$(openssl rand -hex 24)"
printf '%s' "$nuevo" | docker exec -i chatwoot-negocio-rails bundle exec rails runner \
  'b = AgentBot.all.to_a; raise "se esperaba un agent bot y hay #{b.size}" unless b.size == 1; b.first.update!(secret: STDIN.read.strip)' \
  >/dev/null 2>&1 || { echo "ERROR: Chatwoot no aceptó el secreto nuevo" >&2; exit 1; }
if grep -q '^CHATWOOT_BOT_SECRETO=' "$ENV_AGENTE"; then
  t="$(mktemp)"; grep -v '^CHATWOOT_BOT_SECRETO=' "$ENV_AGENTE" > "$t"; printf 'CHATWOOT_BOT_SECRETO=%s\n' "$nuevo" >> "$t"
  cat "$t" > "$ENV_AGENTE"; rm -f "$t"
else
  printf 'CHATWOOT_BOT_SECRETO=%s\n' "$nuevo" >> "$ENV_AGENTE"
fi
# Comprobación por hash: Chatwoot descifra y compara con lo escrito.
esperado="$(printf '%s' "$nuevo" | sha256sum | cut -c1-16)"
# Con marcador: `rails runner` mezcla avisos (RubyLLM) en la salida estándar.
real="$(docker exec chatwoot-negocio-rails bundle exec rails runner 'print "HASH=" + Digest::SHA256.hexdigest(AgentBot.first.secret)[0,16]' 2>/dev/null | grep -o 'HASH=[0-9a-f]*' | cut -d= -f2)"
[ "$esperado" = "$real" ] || { echo "ERROR: el secreto en Chatwoot no coincide con el escrito" >&2; exit 1; }
echo "[ok] secreto del bot rotado; coincide en Chatwoot y en $ENV_AGENTE"
if [ -L /opt/agente-ia/actual ]; then
  cd /opt/agente-ia/actual
  VERSION="$(cat /opt/agente-ia/.commit-desplegado)" AGENTE_ENV_FILE="$ENV_AGENTE" \
    docker compose -p agente-ia --project-directory . -f ops/compose/prod/agente.yml --env-file "$ENV_AGENTE" up -d --no-build agente >/dev/null 2>&1
  for _ in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' agente-ia)" = healthy ] && break; sleep 3; done
  echo "[ok] agente-ia recreado: $(docker inspect -f '{{.State.Health.Status}}' agente-ia)"
fi
