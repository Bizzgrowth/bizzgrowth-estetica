# meta-simulador

Simulador de la API de WhatsApp Cloud (Graph API de Meta) para probar la bandeja de WhatsApp de Chatwoot, el CRM y el
agente de IA **sin Meta y con datos ficticios**. Imita solo lo que usa Chatwoot y le envía los webhooks de entrada firmados
como lo haría Meta. Es un servicio NestJS determinista: no hay ningún modelo de lenguaje, y nunca llama a Meta.

Uso desde la raíz del proyecto: [../docs/whatsapp.md](../docs/whatsapp.md) (sección «Probar sin Meta»).

```bash
./instalar.sh --completo --simulador        # levanta todo y crea la bandeja «WhatsApp simulado»
```

## Puertos

| Puerto | Qué es |
|---|---|
| 4300 | API Graph simulada (dentro de la red de Docker; Chatwoot apunta aquí con `WHATSAPP_CLOUD_BASE_URL`) |
| 4301 | Página tipo WhatsApp y API de pruebas, con contraseña (usuario `simulador`, clave `SIMULADOR_CLAVE`). Publicada en `127.0.0.1:${SIMULADOR_PUERTO}` |

El simulador solo descarga adjuntos cuyo enlace sea de Chatwoot, sin seguir redirecciones, con tope de tamaño y de frecuencia.

## Rutas del puerto 4300

| Ruta | Qué hace |
|---|---|
| `POST /{versión}/{phone_number_id}/messages` | Envío de texto, plantilla, mensaje interactivo, imagen, audio, video, documento o sticker; responde como Meta |
| `GET /{versión}/{waba_id}/message_templates` | Plantillas ficticias aprobadas |
| `GET /{versión}/{waba_id}/phone_numbers` | El número simulado |
| `GET /{versión}/{media_id}` | Datos del archivo (URL firmada con caducidad) |
| cualquier otra `/{versión}/…` | Error con el formato de Meta |

## Rutas del puerto 4301

| Ruta | Qué hace |
|---|---|
| `GET /` | Página tipo WhatsApp con el aviso «SIMULADOR — datos ficticios» |
| `POST /simular/entrante` | Simula un mensaje entrante de un contacto de prueba |
| `GET /api/estado` · `GET /api/clientes/{telefono}/mensajes` · `GET /api/media/{id}` · `GET /api/trazas` | Estado, mensajes, archivos y trazas |
| `DELETE /api/datos` | Borra todo |
| `GET /salud` | Comprobación de salud, sin contraseña |

Las escrituras de la página exigen `Content-Type: application/json` y el mismo origen. Hay límites de peticiones por minuto
y por IP.

## Variables

Las genera `instalar.sh` en el `.env` de la raíz: `SIMULADOR_CLAVE`, `SIMULADOR_APP_SECRET`, `SIMULADOR_VERIFY_TOKEN`; y,
opcionales, `SIMULADOR_PHONE_NUMBER_ID`, `SIMULADOR_WABA_ID` y `SIMULADOR_NUMERO` (identificadores ficticios).

## Desarrollo

```bash
npm ci
npm run build
npm test        # comprueba tipos y corre las pruebas
```

Para volver a Meta real: quita `WHATSAPP_CLOUD_BASE_URL` del `.env` y recrea `chatwoot` y `chatwoot-sidekiq`.
