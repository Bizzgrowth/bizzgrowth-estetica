# Producción: un servidor con Docker

Ejemplo genérico para poner Bizzgrowth CRM en un servidor propio (VPS, máquina virtual o equipo en tu oficina).
Todo corre con Docker Compose en una sola máquina; un proxy (Caddy) publica el panel y Chatwoot con HTTPS
automático y nada más queda expuesto.

## Qué necesitas

- Un servidor Linux con Docker y Docker Compose v2, mínimo 4 GB de RAM y 2 CPU para el perfil `crm`; 8 GB para el `completo`.
- Dos nombres de dominio apuntando por DNS a la IP del servidor: uno para el panel (`crm.tuempresa.com`) y otro para
  Chatwoot (`chat.tuempresa.com`). Con solo el perfil `crm` basta el del panel.
- Puertos 80 y 443 abiertos en el cortafuegos. Ningún otro puerto debe estar abierto.

## Puesta en marcha

```bash
git clone <este-repositorio> crm && cd crm
./instalar.sh --solo-env --completo     # crea .env con los secretos al azar (o --solo-env para el perfil crm)
```

Edita `.env` y completa:

```
PANEL_URL=https://crm.tuempresa.com
CHATWOOT_URL_PUBLICA=https://chat.tuempresa.com
CHATWOOT_FORCE_SSL=true
BIND=127.0.0.1
DOMINIO_PANEL=crm.tuempresa.com
DOMINIO_CHATWOOT=chat.tuempresa.com
CORREO_TLS=tu-correo@tuempresa.com
COMPOSE_FILE=docker-compose.yml:ops/produccion/docker-compose.produccion.yml
COMPOSE_PROFILES=completo,produccion
DEEPSEEK_API_KEY=...        # o la clave de Anthropic, OpenAI o Gemini
```

Y levanta:

```bash
docker compose up -d --build
./ops/chatwoot/configurar.sh        # una vez: cuenta, bot del agente, equipos, etiquetas, webhooks y pestañas del CRM
```

(`./instalar.sh --completo` hace lo mismo para una prueba local; en producción es preferible hacerlo por pasos.)

Entra a `https://crm.tuempresa.com` con el usuario `SEED_OWNER_EMAIL` y su contraseña (`SEED_OWNER_PASSWORD`, en `.env`),
y cámbiala. Lo mismo en Chatwoot con `CHATWOOT_ADMIN_EMAIL` y `CHATWOOT_ADMIN_PASSWORD`.

## Conectar WhatsApp

- Por QR (la app del celular): `./ops/evolution/conectar-numero.sh "Ventas"`, o desde el panel (Chatwoot › «Números por QR»).
- Por la API de Meta: en Chatwoot, «Añadir bandeja» › WhatsApp Cloud, con el webhook que Chatwoot muestra
  (`https://chat.tuempresa.com/webhooks/whatsapp/...`).
- Para que el agente de IA y el CRM atiendan esa bandeja: `./ops/chatwoot/configurar.sh --bandeja "<nombre o id>"`.

## Qué queda publicado

| Servicio | Acceso |
|---|---|
| Panel del CRM y su API (`/api`) | `https://DOMINIO_PANEL` (por el proxy) |
| Chatwoot | `https://DOMINIO_CHATWOOT` (por el proxy) |
| API, agente, gateway del modelo, Evolution, Postgres, Redis | solo dentro de la red de Docker |

El agente recibe los mensajes de Chatwoot por la red interna (`http://agente-ia:4100`); Chatwoot lleva
`SAFE_FETCH_ALLOW_PRIVATE_NETWORK=true` justamente para eso. Si prefieres separar servicios en varias máquinas, quítalo y usa
URLs públicas con TLS entre ellos.

## Copias de seguridad

`ops/produccion/respaldar.sh` vuelca las cuatro bases, los archivos de Chatwoot, las sesiones de Evolution y el `.env`.
Se configura con variables o con un `ops/produccion/respaldo.conf` (no se versiona):

```
DESTINO=/var/respaldos/crm            # carpeta local
RETENCION_DIAS=14
DESTINO_REMOTO=nube:mi-bucket/crm     # opcional: cualquier destino de rclone (S3, Google Drive, SFTP...)
CLAVE_ARCHIVO=/root/.clave-respaldo   # opcional: cifra la copia (AES-256) antes de guardarla o subirla
```

Programa una por noche con cron: `15 3 * * * cd /ruta/crm && ops/produccion/respaldar.sh >> respaldos/respaldo.log 2>&1`.
Prueba que funciona con `ops/produccion/respaldar.sh --probar`.

**Guarda el `.env` por separado y a salvo.** Lleva `CIFRADO_CLAVE` y `HMAC_CLAVE`: sin ellas los datos personales cifrados
no se pueden leer ni con una copia perfecta de la base.

### Restaurar

```bash
ops/produccion/restaurar.sh respaldos/crm-AAAAMMDD-HHMMSS.tar.enc /root/.clave-respaldo
```

Reemplaza el contenido de las bases (pide escribir `RESTAURAR`). Los archivos de Chatwoot y las sesiones de Evolution
quedan extraídos en `respaldos/extraido-*/` como `.tar`; para devolverlos:
`docker run --rm -i -v bizzgrowth-crm_chatwoot_storage:/d alpine tar -C /d -xf - < respaldos/extraido-*/chatwoot_storage.tar`.
Prueba una restauración en otra máquina antes de necesitarla.

## Actualizar

```bash
git pull
docker compose up -d --build        # las migraciones de la base las aplica la API al arrancar
```

Antes de actualizar, haz una copia (`respaldar.sh`). Para volver atrás: `git checkout <versión anterior>` y el mismo comando.
Para subir de versión Chatwoot o Evolution, cambia `CHATWOOT_IMAGEN` o `EVOLUTION_IMAGEN` en `.env` y consulta sus notas de versión.

## Seguridad básica

- `.env` con permisos `600` y fuera de cualquier repositorio. Rota las claves de proveedores del modelo si se filtran.
- Cortafuegos: solo 22 (mejor restringido), 80 y 443.
- Activa la verificación en dos pasos del CRM para los administradores y cambia las contraseñas de la semilla.
- Mantén el sistema operativo y Docker al día; revisa `docker compose logs` y el espacio en disco.
- Los contenedores guardan logs rotados (10 MB × 5); los datos viven en volúmenes de Docker (`docker volume ls`).

## Monitoreo mínimo

`GET /api/salud` (API), `GET /health` de Chatwoot y `docker compose ps` bastan para un chequeo externo (por ejemplo con un
servicio de monitoreo HTTP sobre `https://crm.tuempresa.com/api/salud`).
