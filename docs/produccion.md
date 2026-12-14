# Producción

Guía corta para publicar Bizzgrowth CRM en un servidor propio con HTTPS, límites de recursos y copias de seguridad. La guía
completa, con todos los pasos y el detalle de copias y restauración, está en
[ops/produccion/README.md](../ops/produccion/README.md); aquí tienes el resumen y los puntos a no olvidar.

## Qué necesitas

- Un servidor Linux con Docker y Compose v2: 4 GB de RAM y 2 CPU para el perfil `crm`; 8 GB para el `completo`.
- Dos nombres de dominio apuntando a la IP del servidor: uno para el panel (`crm.tuempresa.com`) y otro para Chatwoot
  (`chat.tuempresa.com`). Con solo el perfil `crm` basta el del panel.
- Puertos 80 y 443 abiertos. Ningún otro debe estar expuesto a internet (mejor restringe también el 22).

## Pasos

```bash
git clone <este-repositorio> crm && cd crm
./instalar.sh --solo-env --completo     # .env con secretos al azar
```

Edita `.env`:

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
DEEPSEEK_API_KEY=...        # o la clave de otro proveedor
```

```bash
docker compose up -d --build
./ops/chatwoot/configurar.sh
```

La capa `ops/produccion/docker-compose.produccion.yml` quita los puertos publicados de los servicios, pone límites de
memoria y añade **Caddy** (`ops/produccion/Caddyfile`), que publica el panel y Chatwoot con certificados Let's Encrypt
automáticos. La API, el agente, la pasarela del modelo, Evolution, PostgreSQL y Redis quedan solo dentro de la red de Docker.

## Antes de abrirlo a clientes

- [ ] Cambiaste las contraseñas de los usuarios de ejemplo (o creaste los tuyos y desactivaste los de ejemplo).
- [ ] `.env` con permisos `600`, fuera de cualquier repositorio, y **copia guardada aparte**. Lleva `CIFRADO_CLAVE` y
      `HMAC_CLAVE`: sin ellas los datos personales cifrados no se pueden leer ni con una copia perfecta de la base.
- [ ] Verificación en dos pasos activada para los administradores (en **Equipo**).
- [ ] Cortafuegos con solo 22, 80 y 443.
- [ ] Una copia de seguridad hecha **y una restauración probada** en otra máquina.
- [ ] Un monitoreo externo sobre `https://crm.tuempresa.com/api/salud`.
- [ ] `AGENTE_SANDBOX` vacío.
- [ ] Las campañas siguen apagadas (`CRM_ENVIO_CAMPANAS`) hasta que tengas plantillas aprobadas y consentimiento de tus contactos.

## Copias de seguridad

```bash
ops/produccion/respaldar.sh --probar        # comprueba que funciona
ops/produccion/respaldar.sh                 # hace una copia
```

Vuelca las bases (`crm`, `agente`, `evolution`, la de Chatwoot), los archivos de Chatwoot, las sesiones de WhatsApp por QR
y el `.env`. Se configura con variables o con `ops/produccion/respaldo.conf`:

```
DESTINO=/var/respaldos/crm            # carpeta local
RETENCION_DIAS=14
DESTINO_REMOTO=nube:mi-bucket/crm     # opcional: cualquier destino de rclone (S3, Google Drive, SFTP...)
CLAVE_ARCHIVO=/root/.clave-respaldo   # opcional: cifra la copia (AES-256)
```

Prográmala cada noche con cron: `15 3 * * * cd /ruta/crm && ops/produccion/respaldar.sh >> respaldos/respaldo.log 2>&1`.

Restaurar (reemplaza el contenido de las bases; pide escribir `RESTAURAR`):

```bash
ops/produccion/restaurar.sh respaldos/crm-AAAAMMDD-HHMMSS.tar.enc /root/.clave-respaldo
```

El CRM también puede subir una copia externa a Google Cloud Storage desde el panel (**Conexiones**).

## Actualizar

```bash
git pull
docker compose up -d --build
```

La API aplica las migraciones al arrancar. Haz una copia antes; para volver atrás, `git checkout <versión anterior>` y el
mismo comando. Para subir de versión Chatwoot o Evolution cambia `CHATWOOT_IMAGEN` o `EVOLUTION_IMAGEN` en `.env`.

## Mantenimiento

- Los logs de los contenedores rotan (10 MB × 5): `docker compose logs -f <servicio>`.
- Los datos viven en volúmenes (`docker volume ls`); vigila el espacio en disco.
- Mantén al día el sistema operativo y Docker.
- Rota las claves de los proveedores del modelo si sospechas una filtración.
