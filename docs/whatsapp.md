# WhatsApp: API oficial de Meta y QR (Evolution)

Hay dos maneras de conectar WhatsApp. Las dos terminan igual: una **bandeja de Chatwoot** que el agente de IA y el CRM
atienden. Puedes usar las dos a la vez, con números distintos.

| | API oficial de Meta (Cloud API) | Por QR (Evolution API) |
|---|---|---|
| Qué es | El canal oficial de WhatsApp Business | Vincula la app de WhatsApp de un celular, como WhatsApp Web |
| Trámite | Cuenta de Meta Business, número verificado, token | Ninguno: escaneas un QR |
| Campañas masivas y plantillas | Sí (es la forma correcta) | No: un uso masivo puede suspender el número |
| Estabilidad | Alta | Depende de WhatsApp Web; el celular debe seguir vinculado |
| Cuándo | Producción, volumen, campañas | Empezar rápido, pruebas, un negocio pequeño |

## Opción A: por QR con Evolution API

Necesita el perfil `completo`.

1. Conecta el número:
   ```bash
   ./ops/evolution/conectar-numero.sh "Ventas"
   ```
   Crea la instancia en Evolution y la bandeja «Ventas» en Chatwoot. También se puede hacer desde Chatwoot, en la
   pestaña **Números por QR** del CRM (si está encendida: `CRM_NUMEROS_QR=encendido`).
2. En Chatwoot abre la bandeja «Ventas»: en el chat **init** aparece el QR.
3. En el celular: WhatsApp › Dispositivos vinculados › Vincular un dispositivo, y escanea.
4. Haz que la IA y el CRM atiendan esa bandeja:
   ```bash
   ./ops/chatwoot/configurar.sh --bandeja "Ventas"
   ```

Útiles: `./ops/evolution/conectar-numero.sh --listar` y `--borrar <instancia>`.

Notas:

- Evolution guarda las sesiones en el volumen `evolution_instances` y su base `evolution` está en el Postgres del CRM. Ambos
  entran en las copias de seguridad de producción.
- Variables: `AUTHENTICATION_API_KEY` (la genera `instalar.sh`), `EVOLUTION_NOMBRE_DISPOSITIVO` (cómo aparece el dispositivo
  en el celular), `EVOLUTION_IMAGEN` y `EVOLUTION_URL_PUBLICA` (solo si Evolution corre en otro servidor).
- El webhook de cada bandeja es `<SERVER_URL>/chatwoot/webhook/<instancia>`; con todo en una máquina viaja por la red de
  Docker.
- Detalles y el arreglo del emparejamiento de la versión 2.3.7: [ops/evolution/README.md](../ops/evolution/README.md).

## Opción B: API oficial de Meta (WhatsApp Cloud)

Chatwoot habla directamente con Meta; el CRM no necesita tus credenciales de Meta para recibir y enviar mensajes.

1. En [Meta for Developers](https://developers.facebook.com/) crea una app de tipo Negocios y añade el producto
   WhatsApp. Anota el identificador del número (*phone number id*), el de la cuenta de WhatsApp Business (*WABA id*) y
   crea un **token permanente** de un usuario del sistema con los permisos `whatsapp_business_messaging` y
   `whatsapp_business_management`.
2. En Chatwoot: Configuración › Bandejas › Añadir bandeja › WhatsApp › **WhatsApp Cloud**. Pega el identificador del
   número, el de la WABA y el token. Chatwoot te muestra la **URL del webhook** y el token de verificación.
3. En el panel de la app de Meta (WhatsApp › Configuración › Webhooks) pega esa URL y el token de verificación y
   suscríbete al campo `messages`. Meta debe poder llamar a tu Chatwoot: necesita una dirección pública con HTTPS (ver
   [produccion.md](produccion.md)). En un computador local puedes usar el simulador, más abajo.
4. Haz que la IA y el CRM atiendan esa bandeja:
   ```bash
   ./ops/chatwoot/configurar.sh --bandeja "<nombre o id de la bandeja>"
   ```

Alternativa dentro del CRM: la pestaña **Números oficiales** de Chatwoot permite al equipo conectar números de la Cloud API
(identificador, WABA y token) sin entrar a la configuración de Chatwoot. Se enciende con `CRM_NUMEROS_OFICIALES=encendido`
y necesita `CHATWOOT_BANDEJAS_CRM` y un `CHATWOOT_TOKEN` de administrador. El token de Meta lo guarda Chatwoot, no el CRM.

### Plantillas y campañas

Fuera de la ventana de 24 horas, WhatsApp solo permite enviar **plantillas aprobadas** por Meta.

- Las plantillas se crean en el panel: **Campañas › Plantillas de WhatsApp**. Quedan como borrador.
- Para enviarlas a revisión de Meta desde el CRM, enciende `MEJORAS_PLANTILLAS_META=1` y rellena `META_WABA_ID`,
  `META_TOKEN_PLANTILLAS` y `META_GRAPH_VERSION` (la versión vigente de la Graph API, por ejemplo `v23.0`). Sin eso, el
  botón «Enviar a Meta para revisión» sale deshabilitado y dice por qué.
- El envío real de campañas está **apagado por defecto** (`CRM_ENVIO_CAMPANAS`). Se enciende con `panel` y se activa
  desde el módulo Campañas. Hay topes y frenos: mensajes por minuto, tope diario, presupuesto mensual, palabras de baja y
  exclusión de quien ya fue atendido. Ver [configuracion.md](configuracion.md).
- Respeta las reglas de Meta y de tu país sobre consentimiento: solo escribe por campaña a quien aceptó recibir mensajes.

## Instagram y Facebook Messenger

Se conectan como bandejas de Chatwoot (Facebook e Instagram) y, para comentarios y avisos de la app, desde el panel en
**Conexiones**. Las variables `CRM_REDES_DM`, `CRM_REDES_BOT`, `CRM_REDES_COMENTARIOS` y `CRM_META_*` controlan qué se
atiende y quién responde. `CRM_REDES_COMENTARIOS` admite `sombra`: recibe los avisos de Meta y registra qué respondería,
sin publicar nada, para que pruebes con tranquilidad. Los avisos de Meta llegan a `https://<tu-panel>/api/webhooks/meta`,
firmados con la clave de la app (`CRM_META_APP_SECRETO`).

## Probar sin Meta: el simulador

Para desarrollar o aprender sin enviar mensajes reales:

```bash
./instalar.sh --completo --simulador
```

Levanta `meta-simulador`, que imita la API de WhatsApp Cloud con contactos ficticios, y crea la bandeja «WhatsApp
simulado» en Chatwoot ya conectada al agente. La página del simulador (un chat tipo WhatsApp) está en
http://localhost:4301, usuario `simulador` y la contraseña `SIMULADOR_CLAVE` del `.env`. Escribe como si fueras un
cliente y verás cómo contesta el agente. Para volver a Meta real, quita `WHATSAPP_CLOUD_BASE_URL` del `.env` y recrea
`chatwoot` y `chatwoot-sidekiq`.

Más: [meta-simulador/README.md](../meta-simulador/README.md).
