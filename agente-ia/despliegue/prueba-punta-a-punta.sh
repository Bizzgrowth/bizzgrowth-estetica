#!/usr/bin/env bash
# Verificador de la fase 1 de ADR-018: el agente atiende de verdad en Chatwoot.
# Se ejecuta EN EL SERVIDOR y sale con error si cualquier comprobación falla.
#
#   prueba-punta-a-punta.sh https://agente.<dominio>/webhooks/chatwoot [bandeja]
#
# `bandeja` (o la variable BANDEJA): id o nombre EXACTO de la bandeja donde se
# prueba; por defecto «WhatsApp CRM», la de pruebas. Antes tomaba la primera
# de la lista y, con «WhatsApp SIMULADOR», podía probar en la que no
# era. Falla antes de crear nada si la bandeja no existe, si el nombre lo
# tienen dos o si no la atiende el agent bot. Con SOLO_BANDEJA=1 solo dice qué
# bandeja usaría y sale.
#
# Usa conversaciones nuevas en el inbox (contacto «Prueba agente», teléfono de
# prueba fijo) y las deja resueltas al terminar. Comprueba:
#   1. un mensaje entrante recibe respuesta del bot (remitente AgentBot);
#   2. reentregar el mismo evento firmado no produce una segunda respuesta;
#   3. pedir una asesora → respuesta, nota privada y conversación «open»;
#   4. con el corte activo (ajustes_cuenta.bot_pausado) → ninguna respuesta
#      pública, nota privada y «open». El corte se restaura al salir, pase lo
#      que pase.
# Desde la la ráfaga y el historial están en el Redis sin
#   persistencia (agente-ia-redis-volatil) y el agente apunta a él.
# además: al escalar, equipo «contact center», etiqueta del motivo
#   y datos del CRM en la conversación; una respuesta de una persona registra
#   la primera respuesta del lead en el CRM; un recordatorio del CRM abre la
#   conversación para «recepción» con su etiqueta. Desde H4 (plan de Chatwoot):
#   y sin asignar (no se la queda el usuario técnico «CRM (automático)»).
set -uo pipefail
URL_WEBHOOK="${1:?uso: prueba-punta-a-punta.sh <url-del-webhook-del-agente> [bandeja: id o nombre; por defecto «WhatsApp CRM»]}"
BANDEJA="${2:-${BANDEJA:-WhatsApp CRM}}"
TELEFONO_PRUEBA="+573009990001"
fallos=0
ok()   { echo "  [ok] $*"; }
mal()  { echo "  [FALLO] $*"; fallos=$((fallos + 1)); }

# Llamada a la API de Chatwoot como administrador, desde crm-api (red interna).
cw() { # cw METODO RUTA [JSON]
  docker exec -e METODO="$1" -e RUTA="$2" -e CUERPO="${3:-}" crm-negocio-api node -e '
    const base = `${process.env.CHATWOOT_URL}/api/v1/accounts/${process.env.CHATWOOT_CUENTA_ID}`;
    fetch(base + process.env.RUTA, { method: process.env.METODO,
      headers: { "Content-Type": "application/json", api_access_token: process.env.CHATWOOT_TOKEN },
      body: process.env.CUERPO || undefined })
      .then(async r => { const t = await r.text(); if (!r.ok) { console.error(r.status, t.slice(0, 300)); process.exit(1); } console.log(t || "{}"); })
      .catch(e => { console.error(e.message); process.exit(1); });'
}
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

# La bandeja pedida, por id o por nombre exacto; ninguna o dos → se para aquí, sin crear nada.
eleccion="$(cw GET /inboxes | BANDEJA="$BANDEJA" python3 -c '
import json, os, sys
d = json.load(sys.stdin).get("payload") or []
p = os.environ["BANDEJA"].strip()
e = [i for i in d if (str(i["id"]) == p if p.isdigit() else i.get("name") == p)]
hay = ", ".join(str(i["id"]) + " «" + str(i.get("name")) + "»" for i in d) or "ninguna"
if len(e) == 1:
    print(str(e[0]["id"]) + "\t" + str(e[0].get("name")))
else:
    print("ERROR\tbandeja «" + p + "»: " + str(len(e)) + " coincidencias (hay: " + hay + ")")')"
if [ "${eleccion%%$'\t'*}" = ERROR ] || [ -z "$eleccion" ]; then
  echo "ERROR ${eleccion#*$'\t'}" >&2; echo "RESUMEN fallos=1"; exit 1
fi
inbox="${eleccion%%$'\t'*}"; nombre_bandeja="${eleccion#*$'\t'}"
bot_bandeja="$(cw GET "/inboxes/$inbox/agent_bot" | json '((d or {}).get("agent_bot") or d or {}).get("name") or ""' 2>/dev/null)"
if [ -z "$bot_bandeja" ]; then
  echo "ERROR la bandeja $inbox «${nombre_bandeja}» no la atiende el agent bot: conectar-chatwoot.sh <url> $inbox" >&2; echo "RESUMEN fallos=1"; exit 1
fi
echo "== bandeja $inbox «${nombre_bandeja}», atendida por «${bot_bandeja}»"
[ "${SOLO_BANDEJA:-}" = 1 ] && exit 0
contacto="$(cw GET "/contacts/search?q=%2B573009990001" | json '(d["payload"][0]["id"] if d["payload"] else "")')"
if [ -z "$contacto" ]; then
  contacto="$(cw POST /contacts "{\"name\":\"Prueba agente\",\"phone_number\":\"$TELEFONO_PRUEBA\"}" | json 'd["payload"]["contact"]["id"]')"
fi

nueva_conversacion() {
  local fuente
  fuente="$(cw POST "/contacts/$contacto/contact_inboxes" "{\"inbox_id\":$inbox}" | json 'd["source_id"]')"
  cw POST /conversations "{\"source_id\":\"$fuente\",\"inbox_id\":$inbox,\"contact_id\":$contacto}" | json 'd["id"]'
}
escribir() { # escribir CONVERSACION TEXTO → id del mensaje
  cw POST "/conversations/$1/messages" "{\"content\":\"$2\",\"message_type\":\"incoming\"}" | json 'd["id"]'
}
# Respuestas del bot visibles para el cliente, notas privadas y estado.
leer() { # leer CONVERSACION → "publicas_bot notas estado"
  local estado mensajes
  estado="$(cw GET "/conversations/$1" | json 'd["status"]')"
  mensajes="$(cw GET "/conversations/$1/messages")"
  echo "$mensajes" | python3 -c "
import json,sys; d=json.load(sys.stdin)['payload']
pub=sum(1 for m in d if m.get('message_type')==1 and not m.get('private') and (m.get('sender') or {}).get('type')=='agent_bot')
notas=sum(1 for m in d if m.get('private'))
print(pub, notas, '$estado')"
}
# Equipo, etiquetas y atributos de una conversación, en una línea JSON.
detalle() {
  cw GET "/conversations/$1" | python3 -c "
import json,sys; d=json.load(sys.stdin)
print(json.dumps({'equipo': ((d.get('meta') or {}).get('team') or {}).get('name'), 'etiquetas': d.get('labels', []), 'atributos': d.get('custom_attributes', {})}))"
}
esperar() { # esperar CONVERSACION CONDICION_PYTHON(p,n,e) SEGUNDOS
  local i r
  for i in $(seq 1 "$3"); do
    r="$(leer "$1")"; set -- "$1" "$2" "$3"
    if python3 -c "p,n,e='$r'.split(); p=int(p); n=int(n); import sys; sys.exit(0 if ($2) else 1)"; then echo "$r"; return 0; fi
    sleep 1
  done
  echo "$r"; return 1
}

echo "== 1. responde"
c1="$(nueva_conversacion)"; m1="$(escribir "$c1" "hola, quiero información")"
if r="$(esperar "$c1" 'p>=1' 30)"; then ok "conversación $c1: el bot respondió (públicas/notas/estado: $r)"; else mal "conversación $c1 sin respuesta del bot en 30 s ($r)"; fi

echo "== 2. reentrega idempotente"
cuerpo="{\"event\":\"message_created\",\"id\":$m1,\"content\":\"hola, quiero información\",\"message_type\":\"incoming\",\"private\":false,\"conversation\":{\"id\":$c1,\"status\":\"pending\"},\"sender\":{\"id\":$contacto,\"name\":\"Prueba agente\",\"phone_number\":\"$TELEFONO_PRUEBA\"}}"
secreto="$(grep '^CHATWOOT_BOT_SECRETO=' /opt/agente-ia/.env | cut -d= -f2-)"
ts="$(date +%s)"
firma="$(printf '%s.%s' "$ts" "$cuerpo" | openssl dgst -sha256 -hmac "$secreto" | awk '{print $NF}')"
antes="$(leer "$c1" | cut -d' ' -f1)"
codigo="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL_WEBHOOK" -H 'Content-Type: application/json' \
  -H "X-Chatwoot-Timestamp: $ts" -H "X-Chatwoot-Signature: sha256=$firma" --data "$cuerpo")"
sleep 6
despues="$(leer "$c1" | cut -d' ' -f1)"
estado_turno="$(docker exec agente-ia-postgres psql -U agente -d agente -Atc "select estado from turnos where chatwoot_mensaje_id = $m1")"
if [ "$codigo" = 200 ] && [ "$antes" = "$despues" ] && [ "$estado_turno" = enviado ]; then
  ok "reentrega aceptada (200) sin segunda respuesta; turno $m1 sigue «${estado_turno}»"
else
  mal "reentrega: http=$codigo respuestas antes=$antes después=$despues turno=$estado_turno"
fi
sinfirma="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$URL_WEBHOOK" -H 'Content-Type: application/json' --data "$cuerpo")"
[ "$sinfirma" = 401 ] && ok "sin firma: 401" || mal "sin firma devolvió $sinfirma"

echo "== 3. pide una asesora"
escribir "$c1" "quiero hablar con una asesora" >/dev/null
if r="$(esperar "$c1" "p>=2 and n>=1 and e=='open'" 30)"; then ok "respuesta + nota privada + open ($r)"; else mal "no pasó a personas como se esperaba ($r)"; fi
d="$(detalle "$c1")"
echo "$d" | python3 -c "
import json,sys; d=json.load(sys.stdin); a=d['atributos']
assert d['equipo']=='contact center', d
assert 'pide-humano' in d['etiquetas'], d
assert a.get('tipo_contacto') in ('Lead','Cliente') and a.get('consentimiento_datos') and '/panel/' in a.get('ficha_crm',''), d" \
  && ok "equipo, etiqueta y datos del CRM en la conversación ($d)" || mal "faltan equipo/etiqueta/atributos: $d"

echo "== 3b. primera respuesta humana → CRM"
lead="$(docker exec agente-ia-postgres psql -U agente -d agente -Atc "select persona_id from conversaciones where chatwoot_conversacion_id = $c1 and persona_tipo = 'lead'")"
antes="$(docker exec crm-negocio-postgres psql -U negocio -d negocio -Atc "select coalesce(primera_respuesta_en::text, '') from leads where id = '$lead'")"
mh="$(cw POST "/conversations/$c1/messages" '{"content":"Hola, soy del equipo. Te ayudo.","message_type":"outgoing"}' | json 'd["id"]')"
sleep 6
auditada="$(docker exec crm-negocio-postgres psql -U negocio -d negocio -Atc "select count(*) from auditoria where accion = 'lead_primera_respuesta' and recurso_id = '$lead' and despues->>'chatwootMensajeId' = '$mh'")"
despues="$(docker exec crm-negocio-postgres psql -U negocio -d negocio -Atc "select coalesce(primera_respuesta_en::text, '') from leads where id = '$lead'")"
if [ -z "$antes" ] && [ -n "$despues" ] && [ "$auditada" = 1 ]; then ok "lead $lead: primera respuesta registrada ($despues) y auditada"
elif [ -n "$antes" ] && [ "$antes" = "$despues" ] && [ "$auditada" = 0 ]; then ok "lead $lead ya tenía primera respuesta ($antes): no se pisa"
else mal "primera respuesta: lead=$lead antes=$antes después=$despues auditada=$auditada"; fi

echo "== 4. corte activo"
restaurar() { docker exec crm-negocio-postgres psql -U negocio -d negocio -qc "update ajustes_cuenta set bot_pausado = false" >/dev/null; }
trap restaurar EXIT
docker exec crm-negocio-postgres psql -U negocio -d negocio -qc "update ajustes_cuenta set bot_pausado = true" >/dev/null
c2="$(nueva_conversacion)"; escribir "$c2" "hola" >/dev/null
if r="$(esperar "$c2" "p==0 and n>=1 and e=='open'" 30)"; then ok "con corte: sin respuesta, nota y open ($r)"; else mal "con corte se esperaba silencio + nota + open ($r)"; fi
detalle "$c2" | python3 -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if 'pausa-agente' in d['etiquetas'] else 1)" \
  && ok "etiqueta pausa-agente" || mal "falta la etiqueta pausa-agente: $(detalle "$c2")"
restaurar; trap - EXIT
[ "$(docker exec crm-negocio-postgres psql -U negocio -d negocio -Atc "select bool_or(bot_pausado) from ajustes_cuenta")" = f ] \
  && ok "corte restaurado" || mal "¡el corte quedó activo!"

echo "== 5. recordatorio del CRM → Recepción"
# El adaptador real del CRM contra el Chatwoot real, con un teléfono de prueba.
c3="$(docker exec crm-negocio-api node -e '
const { MensajeriaChatwoot } = require("./dist/backend/src/integraciones/chatwoot");
const c = { chatwoot: { url: process.env.CHATWOOT_URL, token: process.env.CHATWOOT_TOKEN, cuentaId: process.env.CHATWOOT_CUENTA_ID,
  inboxId: process.env.CHATWOOT_INBOX_ID, equipoRecepcionId: process.env.CHATWOOT_EQUIPO_RECEPCION_ID || null } };
new MensajeriaChatwoot(c).enviar({ destinatario: "+573009990002", nombre: "Prueba recordatorio", texto: "Prueba: te recordamos tu cita de mañana.", equipo: "recepcion", etiqueta: "recordatorio-cita", referencia: "prueba" })
  .then(async r => {
    const base = `${process.env.CHATWOOT_URL}/api/v1/accounts/${process.env.CHATWOOT_CUENTA_ID}`;
    const h = { api_access_token: process.env.CHATWOOT_TOKEN };
    const busq = await (await fetch(base + "/contacts/search?q=%2B573009990002", { headers: h })).json();
    const contacto = busq.payload.find(x => x.phone_number === "+573009990002");
    const convs = await (await fetch(base + `/contacts/${contacto.id}/conversations`, { headers: h })).json();
    const conv = convs.payload.find(x => x.status !== "resolved");
    console.log(conv.id);
  }).catch(e => { console.error(e.message); process.exit(1); })' 2>&1)"
d="$(detalle "$c3" 2>/dev/null)"; estado="$(cw GET "/conversations/$c3" | json 'd["status"]' 2>/dev/null)"
echo "$d" | python3 -c "
import json,sys; d=json.load(sys.stdin)
assert d['equipo']=='recepción', d
assert 'recordatorio-cita' in d['etiquetas'], d" 2>/dev/null && [ "$estado" = open ] \
  && ok "conversación $c3 abierta para recepción con su etiqueta ($d)" || mal "recordatorio: conv=$c3 estado=$estado detalle=$d"
# H4: el CRM la abre con su usuario técnico (rol agente) y Chatwoot se la asignaría a él
# (handle_human_open); el adaptador la devuelve a quien la tenía, aquí a nadie.
asignado="$(cw GET "/conversations/$c3" | json '(d.get("meta") or {}).get("assignee")' 2>/dev/null)"
[ "$asignado" = None ] && ok "conversación $c3 sin asignar (no se la queda el usuario técnico del CRM)" \
  || mal "recordatorio: conv=$c3 quedó asignada: $asignado"

# la ráfaga y el historial viven en un Redis SIN persistencia
# (agente-ia-redis-volatil: sin AOF, sin RDB, /data en memoria) y el agente apunta a él.
rv() { docker exec agente-ia-redis-volatil sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning CONFIG GET "$0" | sed -n 2p' "$1"; }
aof="$(rv appendonly 2>/dev/null)"; save="$(rv save 2>/dev/null; echo x)"; save="${save%x}"; save="${save%$'\n'}"
datos="$(docker inspect -f '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}' agente-ia-redis-volatil 2>/dev/null)"
url="$(docker exec agente-ia printenv REDIS_VOLATIL_URL 2>/dev/null)"
if [ "$aof" = no ] && [ -z "$save" ] && ! printf '%s' "$datos" | grep -q 'volume:/data' && [ "${url#*@}" = redis-volatil:6379 ]; then
  ok "ráfaga e historial en el Redis sin persistencia (appendonly=no, save vacío, /data sin volumen)"
else
  mal "Redis de la ráfaga: appendonly=${aof:-?} save=«${save}» montajes=«${datos}» REDIS_VOLATIL_URL=${url:+…@${url#*@}}"
fi

# el agente usa la ráfaga y el historial solo si comprobó que ese Redis no persiste; /salud lo dice.
mv="$(docker exec agente-ia node -e "fetch('http://127.0.0.1:4100/salud').then(r=>r.json()).then(j=>console.log(JSON.stringify(j.memoriaVolatil||{}))).catch(()=>console.log('{}'))" 2>/dev/null)"
if echo "$mv" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['rafaga']['activa'] and d['historial']['activa']" 2>/dev/null; then
  ok "memoriaVolatil activa en /salud (ráfaga e historial)"
else
  mal "memoriaVolatil en /salud no está activa: $mv"
fi

for c in $c1 $c2 $c3; do cw POST "/conversations/$c/toggle_status" '{"status":"resolved"}' >/dev/null 2>&1 || true; done
echo "RESUMEN conversaciones=$c1,$c2,$c3 fallos=$fallos"
[ "$fallos" -eq 0 ]
