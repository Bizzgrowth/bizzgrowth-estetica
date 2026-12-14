#!/usr/bin/env bash
# Conecta el agent bot de Chatwoot al agente-ia (ADR-018, fase 1). EN EL SERVIDOR.
#
#   conectar-chatwoot.sh https://agente.<dominio>/webhooks/chatwoot [bandeja]
#
# `bandeja` (o la variable BANDEJA): id o nombre EXACTO de la bandeja de
# Chatwoot que atenderá el bot. Por defecto «WhatsApp CRM», la de pruebas.
# hay más de una bandeja («WhatsApp SIMULADOR»): antes el script
# exigía que hubiera una sola y fallaba; ahora conecta la pedida y no toca
# las demás. Para conectar otra, se vuelve a correr con su id o su nombre.
#
# 1. outgoing_url del bot → el agente (por Caddy: Chatwoot no llama a redes privadas).
# 2. El bot pasa a atender esa bandeja. Si el nombre no existe o lo tienen
#    dos bandejas, falla sin conectar nada y lista las que hay.
# 3. Se retira el webhook de cuenta que apuntaba al CRM: el CRM ya no procesa
#    mensajes. Antes se guarda su definición en /opt/agente-ia/webhook-cuenta-retirado.json.
#
# Usa el token de usuario administrador que ya tiene el CRM (CHATWOOT_TOKEN),
# desde dentro del contenedor crm-negocio-api, por la red `interna`.
set -euo pipefail
url="${1:?uso: conectar-chatwoot.sh <url-del-webhook-del-agente> [bandeja: id o nombre; por defecto «WhatsApp CRM»]}"
bandeja="${2:-${BANDEJA:-WhatsApp CRM}}"
# Dónde queda la definición de los webhooks de cuenta retirados (las pruebas lo cambian).
RETIRADOS="${RETIRADOS:-/opt/agente-ia/webhook-cuenta-retirado.json}"
salida="$(docker exec -i -e URL_AGENTE="$url" -e BANDEJA="$bandeja" crm-negocio-api node - <<'NODE'
const base = `${process.env.CHATWOOT_URL}/api/v1/accounts/${process.env.CHATWOOT_CUENTA_ID}`;
const h = { 'Content-Type': 'application/json', api_access_token: process.env.CHATWOOT_TOKEN };
const llamar = async (metodo, ruta, cuerpo) => {
  const r = await fetch(base + ruta, { method: metodo, headers: h, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${metodo} ${ruta}: ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : {};
};
(async () => {
  const bots = await llamar('GET', '/agent_bots');
  if (bots.length !== 1) throw new Error(`se esperaba un bot y hay ${bots.length}`);
  const bot = bots[0];
  await llamar('PATCH', `/agent_bots/${bot.id}`, { outgoing_url: process.env.URL_AGENTE });
  const inboxes = (await llamar('GET', '/inboxes')).payload ?? [];
  const pedida = String(process.env.BANDEJA ?? '').trim();
  const elegidas = /^\d+$/.test(pedida) ? inboxes.filter(i => String(i.id) === pedida) : inboxes.filter(i => i.name === pedida);
  const hay = inboxes.map(i => `${i.id} «${i.name}»`).join(', ') || 'ninguna';
  if (elegidas.length !== 1) throw new Error(`bandeja «${pedida}»: ${elegidas.length} coincidencias (hay: ${hay}). Pasar su id o su nombre exacto.`);
  const inbox = elegidas[0];
  await llamar('POST', `/inboxes/${inbox.id}/set_agent_bot`, { agent_bot: bot.id });
  const lista = await llamar('GET', '/webhooks');
  const webhooks = lista.payload?.webhooks ?? lista.payload ?? [];
  console.log('WEBHOOKS_RETIRADOS=' + JSON.stringify(webhooks.map(w => ({ id: w.id, url: w.url, subscriptions: w.subscriptions }))));
  for (const w of webhooks) await llamar('DELETE', `/webhooks/${w.id}`);
  const final = await llamar('GET', `/inboxes/${inbox.id}/agent_bot`);
  if (final?.id !== undefined && final.id !== bot.id) throw new Error(`la bandeja ${inbox.id} quedó con otro bot (${final.id})`);
  console.log(`[ok] bot ${bot.id} «${bot.name}» → ${process.env.URL_AGENTE}; bandeja ${inbox.id} «${inbox.name}» atendida por: ${final?.name ?? '?'}; otras bandejas sin tocar: ${inboxes.length - 1}; webhooks de cuenta retirados: ${webhooks.length}`);
})().catch(e => { console.error('ERROR', e.message); process.exit(1); });
NODE
)"
# Lo retirado queda en disco para poder volver a crearlo (sin secretos: solo id, url y eventos).
# Al correrlo otra vez (otra bandeja) ya no hay webhooks que retirar: no se pisa lo guardado con «[]».
retirados="$(printf '%s\n' "$salida" | grep '^WEBHOOKS_RETIRADOS=' | cut -d= -f2-)"
if [ "$retirados" != "[]" ] || [ ! -s "$RETIRADOS" ]; then printf '%s\n' "$retirados" > "$RETIRADOS"; fi
printf '%s\n' "$salida" | grep -v '^WEBHOOKS_RETIRADOS='
