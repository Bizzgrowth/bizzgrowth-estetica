#!/usr/bin/env bash
# Instalador de Bizzgrowth CRM: crea el .env con secretos al azar y levanta la plataforma con Docker Compose.
# No pregunta nada: todo tiene un valor por defecto razonable. Se puede volver a correr sin perder nada
# (solo rellena lo que esté vacío; nunca cambia un secreto que ya existe).
#
#   ./instalar.sh                  perfil «crm»: base de datos, cola, API, worker y panel
#   ./instalar.sh --completo       además: agente de IA, gateway del modelo, Chatwoot y Evolution API (WhatsApp)
#   ./instalar.sh --simulador      además: simulador de la API de WhatsApp de Meta (implica --completo)
#   ./instalar.sh --solo-env       solo crea/completa el .env; no levanta nada
#   ./instalar.sh --correo a@b.com correo del primer usuario (propietario del CRM y administrador de Chatwoot)
#   ./instalar.sh --subred 10.77.0.0/24   subred propia para la red de Docker (o BIZZCRM_SUBNET=... en el entorno o en .env)
#
# Para el agente de IA escribe después, en .env, la clave de al menos un proveedor (DEEPSEEK_API_KEY, ANTHROPIC_API_KEY,
# OPENAI_API_KEY o GEMINI_API_KEY) y corre: docker compose --profile completo up -d --force-recreate llm agente
set -euo pipefail
# Para cambiar el nombre del proyecto de Docker, pon COMPOSE_PROJECT_NAME en .env (compose lo lee solo) o expórtalo.
RAIZ="$(cd "$(dirname "$0")" && pwd)"
cd "$RAIZ"
ENV_ARCHIVO="$RAIZ/.env"
perfil=crm; simulador=0; iniciar=1; correo=""; subred="${BIZZCRM_SUBNET:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --completo) perfil=completo ;;
    --simulador) perfil=completo; simulador=1 ;;
    --solo-env) iniciar=0 ;;
    --correo) correo="${2:?--correo necesita una dirección}"; shift ;;
    --subred) subred="${2:?--subred necesita un CIDR, p. ej. 10.77.0.0/24}"; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "opción desconocida: $1 (usa --help)" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "ERROR: $*" >&2; exit 1; }
command -v openssl >/dev/null || die "hace falta openssl"
if [ "$iniciar" = 1 ]; then
  command -v docker >/dev/null || die "hace falta Docker (https://docs.docker.com/engine/install/)"
  docker compose version >/dev/null 2>&1 || die "hace falta Docker Compose v2 (el comando «docker compose»)"
fi

leer() { local v; v="$(grep -E "^$1=" "$ENV_ARCHIVO" 2>/dev/null | tail -1 | cut -d= -f2- || true)"; printf '%s' "${v%$'\r'}"; }
fijar() { # fijar CLAVE valor — reemplaza la línea o la añade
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
rellenar() { # rellenar CLAVE valor — solo si está vacía
  [ -n "$(leer "$1")" ] || { fijar "$1" "$2"; nuevas=$((nuevas + 1)); }
}

# --- 1. .env
if [ ! -f "$ENV_ARCHIVO" ]; then
  [ -f "$RAIZ/.env.example" ] || die "falta .env.example"
  (umask 077; cp "$RAIZ/.env.example" "$ENV_ARCHIVO")
  echo "[+] .env creado desde .env.example"
else
  echo "[=] .env ya existía: solo se rellena lo que esté vacío"
fi
chmod 600 "$ENV_ARCHIVO"
nuevas=0
h() { openssl rand -hex "$1"; }
clave_usuario() { printf 'Bz-%s-Aa1' "$(h 6)"; }
rellenar POSTGRES_PASSWORD "$(h 24)"; rellenar CRM_DB_PASSWORD "$(h 24)"; rellenar AGENTE_DB_PASSWORD "$(h 24)"
rellenar EVOLUTION_DB_PASSWORD "$(h 24)"; rellenar CHATWOOT_DB_PASSWORD "$(h 24)"; rellenar REDIS_PASSWORD "$(h 24)"
rellenar JWT_SECRETO "$(h 32)"; rellenar CIFRADO_CLAVE "$(h 32)"; rellenar HMAC_CLAVE "$(h 32)"
rellenar AGENTE_TOKEN_SERVICIO "$(h 32)"; rellenar AGENTE_CLAVE_COLA "$(h 32)"
rellenar LITELLM_MASTER_KEY "sk-$(h 32)"
rellenar CHATWOOT_SECRET_KEY_BASE "$(h 64)"
rellenar ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY "$(h 16)"; rellenar ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY "$(h 16)"
rellenar ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT "$(h 16)"
rellenar CHATWOOT_BOT_SECRETO "$(h 24)"; rellenar AUTHENTICATION_API_KEY "$(h 24)"
rellenar SIMULADOR_CLAVE "$(h 16)"; rellenar SIMULADOR_APP_SECRET "$(h 32)"; rellenar SIMULADOR_VERIFY_TOKEN "$(h 16)"
for u in OWNER ADMIN ASESORA PROFESIONAL; do rellenar "SEED_${u}_PASSWORD" "$(clave_usuario)"; done
rellenar CHATWOOT_ADMIN_PASSWORD "$(clave_usuario)!"
if [ -n "$correo" ]; then
  [[ "$correo" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "el correo no parece válido"
  fijar SEED_OWNER_EMAIL "$correo"; fijar CHATWOOT_ADMIN_EMAIL "$correo"
fi
# Nunca se baja de perfil: un .env que ya era «completo» sigue siéndolo.
case "$(leer COMPOSE_PROFILES)" in *completo*) [ "$perfil" = completo ] || { perfil=completo; echo "[=] el .env ya usa el perfil completo"; } ;; esac
fijar COMPOSE_PROFILES "$perfil"
[ "$simulador" = 0 ] || fijar COMPOSE_PROFILES "completo,simulador"

# --- 2. Puertos libres (solo si todavía llevan el valor por defecto del ejemplo)
# Puertos que ya publican los contenedores de este mismo proyecto: no cuentan como ocupados (así al re-ejecutar no se mueven).
proyecto="$(leer COMPOSE_PROJECT_NAME)"; proyecto="${proyecto:-${COMPOSE_PROJECT_NAME:-}}"
[ -n "$proyecto" ] || proyecto="$(basename "$RAIZ" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
propios=""
if command -v docker >/dev/null 2>&1; then
  propios="$(docker ps --filter "label=com.docker.compose.project=$proyecto" --format '{{.Ports}}' 2>/dev/null | grep -oE ':[0-9]+->' | tr -d ':>-' || true)"
fi
ocupado() {
  printf '%s\n' "$propios" | grep -qx "$1" && return 1
  (ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null) | awk '{print $4}' | grep -Eq "[:.]$1\$"
}
for par in PANEL_PUERTO:3000 API_PUERTO:4000 CHATWOOT_PUERTO:3010 AGENTE_PUERTO:4100 EVOLUTION_PUERTO:8080 SIMULADOR_PUERTO:4301; do
  var="${par%%:*}"; def="${par##*:}"; actual="$(leer "$var")"; actual="${actual:-$def}"
  nuevo="$actual"
  while ocupado "$nuevo"; do nuevo=$((nuevo + 1)); done
  if [ "$nuevo" != "$actual" ]; then
    echo "[!] el puerto $actual está ocupado: $var pasa a $nuevo"
    fijar "$var" "$nuevo"
    [ "$var" != PANEL_PUERTO ] || [ "$(leer PANEL_URL)" != "http://localhost:$actual" ] || fijar PANEL_URL "http://localhost:$nuevo"
    [ "$var" != CHATWOOT_PUERTO ] || [ "$(leer CHATWOOT_URL_PUBLICA)" != "http://localhost:$actual" ] || fijar CHATWOOT_URL_PUBLICA "http://localhost:$nuevo"
  fi
done

# --- 2b. Subred de Docker opcional
[ -n "$subred" ] || subred="$(leer BIZZCRM_SUBNET)"
if [ -n "$subred" ]; then
  [[ "$subred" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || die "la subred debe ser un CIDR IPv4, p. ej. 10.77.0.0/24"
  fijar BIZZCRM_SUBNET "$subred"
  if [ ! -f "$RAIZ/docker-compose.override.yml" ] || grep -q 'generado por instalar.sh' "$RAIZ/docker-compose.override.yml"; then
    printf '# generado por instalar.sh (BIZZCRM_SUBNET): subred propia de la red de Docker\nnetworks:\n  default:\n    ipam:\n      config:\n        - subnet: %s\n' "$subred" > "$RAIZ/docker-compose.override.yml"
    echo "[+] subred $subred escrita en docker-compose.override.yml"
  else
    echo "[!] ya existe un docker-compose.override.yml propio: no se toca; añade ahí la subred $subred" >&2
  fi
fi
echo "[ok] .env listo ($nuevas valores generados)"
[ "$iniciar" = 1 ] || { echo "Solo se preparó el .env (--solo-env). Siguiente paso: docker compose up -d --build"; exit 0; }

# --- 3. Levantar
# Si compose falla por Docker (no por el proyecto), da una pista en vez de dejar solo el error crudo.
pista_docker() {
  if grep -q 'fully subnetted' "$salida_compose" 2>/dev/null; then
    cat >&2 <<'T'

Docker se quedó sin rangos de red libres («all predefined address pools have been fully subnetted»).
Fija una subred propia y vuelve a correr el instalador:
    ./instalar.sh --subred 10.77.0.0/24        (o BIZZCRM_SUBNET=10.77.0.0/24 ./instalar.sh)
Si esa subred también choca, prueba otra (p. ej. 10.78.0.0/24 o 172.29.0.0/24; mira las usadas con
`docker network inspect $(docker network ls -q) | grep Subnet`). Alternativas: `docker network prune`
(solo si las redes son tuyas) o ampliar "default-address-pools" en /etc/docker/daemon.json y reiniciar Docker.
T
  fi
  cat >&2 <<'T'

ERROR: docker compose no pudo levantar la plataforma. Causas frecuentes de Docker:
  - puerto ocupado: cambia el puerto en .env (PANEL_PUERTO, API_PUERTO...) y vuelve a correr ./instalar.sh.
  - poco espacio o memoria: `docker system df` y `docker system prune` (revisa antes qué borra).
  - otro proyecto con el mismo nombre: pon COMPOSE_PROJECT_NAME=otro-nombre en .env (o expórtalo) y repite.
  - error de compilación del código (TypeScript/Angular): si el fallo salió durante la construcción de la imagen,
    revisa el error de compilación más arriba; en ese caso no hay contenedores y `docker compose logs` saldrá vacío.
Detalle: docker compose logs
T
}
salida_compose="$(mktemp)"; trap 'rm -f "$salida_compose"' EXIT
# ejecutar COMANDO...: muestra la salida y la guarda para reconocer errores conocidos de Docker
ejecutar() { set +e; "$@" 2>&1 | tee "$salida_compose"; local r=${PIPESTATUS[0]}; set -e; return "$r"; }
perfiles=(--profile "$perfil"); [ "$simulador" = 0 ] || perfiles+=(--profile simulador)
DC=(docker compose "${perfiles[@]}")
"${DC[@]}" config -q || die "docker-compose.yml o .env no son válidos"
if [ "$perfil" = crm ]; then
  echo "==> construyendo y levantando el CRM (la primera vez tarda varios minutos)"
  ejecutar "${DC[@]}" up -d --build || { pista_docker; exit 1; }
else
  echo "==> construyendo y levantando la plataforma completa (la primera vez tarda varios minutos)"
  servicios=(postgres redis api worker web redis-volatil llm chatwoot-postgres chatwoot-redis chatwoot-preparar chatwoot chatwoot-sidekiq evolution-api)
  [ "$simulador" = 0 ] || servicios+=(meta-simulador)
  ejecutar "${DC[@]}" up -d --build "${servicios[@]}" || { pista_docker; exit 1; }
  ejecutar "${DC[@]}" build agente || { pista_docker; exit 1; }
fi

echo "==> esperando a la API"
api="http://127.0.0.1:$(leer API_PUERTO)/api/salud"
listo=0
for _ in $(seq 1 120); do curl -fsS "$api" >/dev/null 2>&1 && { listo=1; break; }; sleep 3; done
[ "$listo" = 1 ] || die "la API no respondió a tiempo (docker compose logs api)"

if [ "$perfil" = completo ]; then
  "$RAIZ/ops/chatwoot/configurar.sh"
  if [ "$simulador" = 1 ]; then "$RAIZ/ops/simulador/crear-bandeja.sh" && "$RAIZ/ops/chatwoot/configurar.sh" --bandeja "WhatsApp simulado"; fi
fi

# --- 4. Resumen
u() { printf '%s' "$(leer "$1")"; }
echo
echo "════════════════════════════════════════════════════════════"
echo " Bizzgrowth CRM está en marcha"
echo
echo " Direcciones (los puertos pueden haberse movido si estaban ocupados; los vigentes están en .env):"
echo "   Panel:     $(u PANEL_URL)"
echo "   API:       http://localhost:$(u API_PUERTO)/api   (inicio de sesión: POST /api/sesion con {\"email\", \"contrasena\"})"
if [ "$perfil" = completo ]; then
  echo "   Agente:    http://localhost:$(u AGENTE_PUERTO)"
  echo "   Chatwoot:  $(u CHATWOOT_URL_PUBLICA)"
  echo "   Evolution: http://localhost:$(u EVOLUTION_PUERTO)   (clave: AUTHENTICATION_API_KEY en .env)"
  echo "   LiteLLM:   sin puerto en el equipo; comprobar con: docker compose exec llm python3 -c \"import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:4000/health/liveliness').read())\""
  [ "$simulador" = 0 ] || echo "   Simulador de Meta: http://localhost:$(u SIMULADOR_PUERTO)"
fi
echo
echo " Usuarios de prueba (las contraseñas están en .env, en la variable indicada):"
echo "   Propietario:  $(u SEED_OWNER_EMAIL)   contraseña: $(u SEED_OWNER_PASSWORD)   (SEED_OWNER_PASSWORD)"
for r in ADMIN ASESORA PROFESIONAL; do
  e="$(u "SEED_${r}_EMAIL")"
  [ -z "$e" ] || echo "   $r:  $e   contraseña en SEED_${r}_PASSWORD"
done
if [ "$perfil" = completo ]; then
  echo "   Chatwoot:     $(u CHATWOOT_ADMIN_EMAIL)   contraseña en CHATWOOT_ADMIN_PASSWORD"
  if [ -z "$(u DEEPSEEK_API_KEY)$(u ANTHROPIC_API_KEY)$(u OPENAI_API_KEY)$(u GEMINI_API_KEY)" ]; then
    echo
    echo " Falta la clave del modelo: escribe DEEPSEEK_API_KEY (u otra de proveedor) en .env y corre"
    echo "   docker compose --profile completo up -d --force-recreate llm agente"
  fi
fi
echo " Cambia las contraseñas al entrar. Para ver los puertos en uso: docker compose ps"
echo "════════════════════════════════════════════════════════════"
