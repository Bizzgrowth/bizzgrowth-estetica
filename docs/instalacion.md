# Instalación

Esta guía pone Bizzgrowth CRM a funcionar en tu computador (o en un servidor) en unos minutos. Para publicarlo en
internet con HTTPS, sigue después [produccion.md](produccion.md).

## Qué necesitas

- Linux, macOS o Windows con WSL2.
- [Docker](https://docs.docker.com/engine/install/) con Compose v2 (el comando `docker compose`).
- `openssl` (viene en casi todos los sistemas) y `curl`.
- Memoria: unos 4 GB libres para el perfil `crm`; unos 8 GB para el `completo`.
- Para el agente de IA, la clave de un proveedor de modelos (DeepSeek, Anthropic, OpenAI o Gemini). Sin ella el CRM
  funciona igual; solo el agente no responde.

## Opción 1: instalador (recomendada)

Desde la carpeta del proyecto:

```bash
./instalar.sh
```

Esto levanta el perfil `crm`: PostgreSQL, Redis, la API, el worker (trabajos en segundo plano) y el panel.

Opciones:

| Opción | Qué hace |
|---|---|
| `--completo` | Suma el agente de IA, la pasarela del modelo (LiteLLM), Chatwoot y Evolution API (WhatsApp por QR) |
| `--simulador` | Suma el simulador de la API de Meta (implica `--completo`); crea una bandeja de WhatsApp de práctica |
| `--solo-env` | Solo prepara el `.env`; no levanta nada |
| `--correo a@b.com` | Correo del primer usuario: dueño del CRM y administrador de Chatwoot |
| `--subred 10.77.0.0/24` | Subred propia para la red de Docker (también `BIZZCRM_SUBNET`); útil si Docker dice «all predefined address pools have been fully subnetted». Escribe `docker-compose.override.yml` |

Qué hace el instalador, en orden:

1. Copia `.env.example` a `.env` (permisos `600`) si no existe.
2. Genera al azar los secretos y las contraseñas que estén vacías. Nunca cambia uno que ya tenga valor, así que se puede
   volver a correr.
3. Si un puerto ya está ocupado por otro programa, usa el siguiente libre y lo anota en el `.env`. Los puertos que ya usa este mismo proyecto no cuentan como ocupados: al volver a correrlo no se mueven. Los puertos vigentes se ven en el `.env`, en el resumen final y con `docker compose ps`.
4. Construye las imágenes y levanta los servicios. La primera vez tarda varios minutos.
5. Espera a que la API responda. En modo completo ejecuta `ops/chatwoot/configurar.sh`, que conecta Chatwoot con el CRM
   y la IA (ver [chatwoot.md](chatwoot.md)).
6. Muestra todas las direcciones (panel, API, agente, Chatwoot, Evolution) y los usuarios de prueba, con la variable del `.env` donde está cada contraseña. El inicio de sesión por API es `POST /api/sesion` con `{"email", "contrasena"}`. LiteLLM no publica puerto; se comprueba con `docker compose exec llm python3 -c "import urllib.request as u;print(u.urlopen('http://127.0.0.1:4000/health/liveliness').read())"`.

La API aplica las migraciones y crea el negocio de ejemplo con sus usuarios al arrancar; no hay que crear la base ni
importar nada.

### Poner la clave del modelo

Edita `.env`, escribe por ejemplo `DEEPSEEK_API_KEY=...` y recrea los dos servicios que la usan:

```bash
docker compose --profile completo up -d --force-recreate llm agente
```

Más detalle de proveedores en [inteligencia-artificial.md](inteligencia-artificial.md).

## Opción 2: Docker Compose a mano

```bash
./instalar.sh --solo-env                 # genera .env con los secretos (agrega --completo si lo quieres completo)
docker compose up -d --build             # usa el perfil de COMPOSE_PROFILES en .env
./ops/chatwoot/configurar.sh             # solo con el perfil completo
```

`COMPOSE_PROFILES` en `.env` decide qué se levanta:

| Perfil | Servicios |
|---|---|
| `crm` | `postgres`, `redis`, `api`, `worker`, `web` |
| `completo` | Lo anterior + `redis-volatil`, `agente`, `llm`, `chatwoot-postgres`, `chatwoot-redis`, `chatwoot-preparar`, `chatwoot`, `chatwoot-sidekiq`, `evolution-api` |
| `simulador` | `meta-simulador` (se combina con `completo`: `COMPOSE_PROFILES=completo,simulador`) |

## Entrar

| | |
|---|---|
| Panel | http://localhost:3000 |
| Chatwoot (perfil completo) | http://localhost:3010 |

Usuario: el de `SEED_OWNER_EMAIL` (por defecto `owner@crm.local`). Contraseña: `SEED_OWNER_PASSWORD` en el `.env`.
Para Chatwoot: `CHATWOOT_ADMIN_EMAIL` y `CHATWOOT_ADMIN_PASSWORD`. Los otros usuarios de prueba
(`admin@`, `asesora@`, `profesional@crm.local`) tienen su contraseña en `SEED_*_PASSWORD`. Cámbialas al entrar.

## Comprobar que todo está bien

```bash
docker compose ps                                  # todos "healthy" o "running"
curl http://localhost:4000/api/salud               # la API responde
docker compose logs -f api                         # ver qué hace la API
```

Si algo no arranca: `docker compose logs <servicio>` (`api`, `worker`, `web`, `agente`, `llm`, `chatwoot`, ...).

## Datos de demostración (opcional)

Para ver el panel con vida (capturas, clases): `node scripts/datos-demo.mjs` desde la carpeta del `.env` carga un negocio ficticio, «Estudio Demo» (servicios, leads, clientes, citas, promociones y una campaña en borrador, sin enviar nada), por la API. Usa `SEED_OWNER_PASSWORD` del `.env` (o `CRM_CONTRASENA`; `CRM_URL`, `CRM_EMAIL` y `CRM_CUENTA_ID` son opcionales) y no se repite si ya los cargaste.

## Parar, actualizar, empezar de cero

```bash
docker compose down            # parar, conservando los datos
docker compose down -v         # parar y BORRAR todos los datos (bases, archivos, sesiones de WhatsApp)
git pull && docker compose up -d --build     # actualizar (la API aplica las migraciones sola)
```

Con `down -v` y volver a levantar se regenera el negocio de ejemplo. Si borras los volúmenes, el `.env` ya no coincide
con lo guardado de Chatwoot: corre otra vez `./ops/chatwoot/configurar.sh`.

## Desarrollo sin Docker (opcional)

Cada paquete tiene su `npm`. Consulta [pruebas.md](pruebas.md) y el README de cada carpeta
(`backend/`, `frontend-crm/`, `agente-ia/`). La API necesita Node 24, PostgreSQL y Redis; lo más simple es levantar
solo `postgres` y `redis` con Docker y correr el resto con `npm`.
