# Evolution API: WhatsApp por QR

Evolution API conecta la app de WhatsApp de un celular (dispositivos vinculados) y la presenta como una bandeja de
Chatwoot. Es la forma rápida de empezar sin tramitar la API oficial de Meta. Vive en el perfil `completo` de
`docker-compose.yml` (servicio `evolution-api`, base `evolution` en el Postgres del CRM).

- Conectar un número: `./ops/evolution/conectar-numero.sh "Ventas"` (o desde Chatwoot, «Números por QR», con el panel del CRM).
  Crea la instancia y la bandeja «Ventas» en Chatwoot; en su chat «init» aparece el QR. En el celular: WhatsApp ›
  Dispositivos vinculados › Vincular un dispositivo.
- Ver instancias: `./ops/evolution/conectar-numero.sh --listar`. Borrar una: `--borrar <instancia>`.
- Que la IA y el CRM atiendan esa bandeja: `./ops/chatwoot/configurar.sh --bandeja "Ventas"`.
- Variables (en `.env`): `AUTHENTICATION_API_KEY` (la genera `instalar.sh`), `EVOLUTION_URL_PUBLICA` (solo si Evolution va en
  otro servidor), `EVOLUTION_IMAGEN` y `EVOLUTION_NOMBRE_DISPOSITIVO`.
- El webhook de cada bandeja es `<SERVER_URL>/chatwoot/webhook/<instancia>`: con todo en una máquina viaja por la red de Docker.
- Imagen propia con el arreglo del emparejamiento por QR de la 2.3.7: `ops/evolution/imagen/LEEME.md`.

Nota: Evolution usa la versión de WhatsApp Web, no la API oficial; un uso masivo o de campañas puede suspender el número.
Para envíos masivos usa la API de Meta (bandeja WhatsApp Cloud en Chatwoot).
