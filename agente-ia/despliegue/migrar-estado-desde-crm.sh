#!/usr/bin/env bash
# Copia el estado de las conversaciones de WhatsApp que guardaba el CRM a la
# base `agente` (ADR-018, fase 1). Idempotente: lo que ya está no se pisa.
#
# Se copia lo que el motor necesita recordar —consentimiento, si ya se
# identificó, insistencias en el precio, a quién corresponde— para que nadie
# reciba otra vez el saludo y la petición de autorización. El estado
# escalada/cerrada NO se copia: quien atiende cada conversación lo dice ahora
# Chatwoot (pending = bot, open = personas).
set -euo pipefail
t="$(mktemp)"; trap 'rm -f "$t"' EXIT
docker exec crm-negocio-postgres psql -U negocio -d negocio -At -F $'\t' -c "
  select c.canal_externo_id, case when c.cliente_id is not null then 'cliente' else 'lead' end,
         coalesce(c.cliente_id, c.lead_id), c.consentimiento, coalesce(c.consentimiento_en::text, ''),
         c.identificada,
         (select count(*) from mensajes m where m.conversacion_id = c.id and m.flags_guardas @> '[\"precio_bloqueado\"]'::jsonb)
  from conversaciones c
  where c.canal = 'whatsapp' and c.canal_externo_id ~ '^[0-9]+\$'" > "$t"
origen="$(wc -l < "$t" | tr -d ' ')"
docker exec -i agente-ia-postgres psql -U agente -d agente -v ON_ERROR_STOP=1 -q -c "
  create temp table entrada (id bigint, tipo text, persona uuid, consentimiento text, consentimiento_en text, identificada boolean, insistencias int);
  copy entrada from stdin;
  insert into conversaciones (chatwoot_conversacion_id, persona_tipo, persona_id, consentimiento, consentimiento_en, identificada, insistencias_precio)
  select id, tipo, persona, consentimiento, nullif(consentimiento_en, '')::timestamptz, identificada, insistencias from entrada
  on conflict (chatwoot_conversacion_id) do nothing;" < "$t"
destino="$(docker exec agente-ia-postgres psql -U agente -d agente -Atc "select count(*) from conversaciones")"
echo "[ok] conversaciones en el CRM: $origen · en la base agente ahora: $destino"
