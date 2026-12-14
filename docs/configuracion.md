# Configuración: variables del `.env`

Toda la configuración vive en un solo archivo, `.env`, en la raíz. Un mismo archivo alimenta a todos los servicios
(`docker-compose.yml` reparte lo que cada uno necesita). `./instalar.sh` lo crea desde [`.env.example`](../.env.example)
y rellena los secretos. **Nunca subas el `.env` a un repositorio.**

Después de cambiar una variable, recrea el servicio que la usa:

```bash
docker compose up -d --force-recreate api worker        # variables del CRM
docker compose --profile completo up -d --force-recreate agente llm    # variables del agente o del modelo
```

Leyenda: **GENERADO** lo escribe `instalar.sh` al azar; **CONFIGURAR** lo escribe `ops/chatwoot/configurar.sh`.
Una variable sin marca tiene un valor por defecto razonable.

## Qué se levanta y dónde

| Variable | Qué es |
|---|---|
| `COMPOSE_PROFILES` | `crm`, `completo` o `completo,simulador`. En producción suma `produccion` |
| `COMPOSE_FILE` | Solo en producción: `docker-compose.yml:ops/produccion/docker-compose.produccion.yml` |
| `PANEL_URL` | Dirección con la que las personas abren el panel (con `https://` y sin barra final en producción) |
| `CHATWOOT_URL_PUBLICA` | Lo mismo para Chatwoot |
| `BIND` | Dirección donde se publican los puertos (`127.0.0.1` = solo esta máquina) |
| `PANEL_PUERTO`, `API_PUERTO`, `CHATWOOT_PUERTO`, `AGENTE_PUERTO`, `EVOLUTION_PUERTO`, `SIMULADOR_PUERTO` | Puertos en el anfitrión (3000, 4000, 3010, 4100, 8080, 4301) |
| `ZONA_HORARIA` | Zona horaria IANA de las bases y los servicios (`America/Bogota` por defecto) |
| `PAIS_FESTIVOS` | Código de país de la tabla de festivos nacionales (`CO` por defecto; `ninguno` los desactiva) |
| `FESTIVOS_NACIONALES_EXTRA` | Fechas `AAAA-MM-DD` separadas por coma que se suman a los festivos nacionales |
| `VERSION` | Etiqueta de las imágenes que construye compose |
| `DOMINIO_PANEL`, `DOMINIO_CHATWOOT`, `CORREO_TLS` | Solo producción con el proxy Caddy: ver [produccion.md](produccion.md) |

## Usuarios iniciales

| Variable | Qué es |
|---|---|
| `SEED_OWNER_EMAIL`, `SEED_ADMIN_EMAIL`, `SEED_ASESORA_EMAIL`, `SEED_PROFESIONAL_EMAIL` | Correos de los cuatro usuarios que crea la API la primera vez que arranca |
| `SEED_OWNER_PASSWORD`, `SEED_ADMIN_PASSWORD`, `SEED_ASESORA_PASSWORD`, `SEED_PROFESIONAL_PASSWORD` | GENERADO. Contraseñas iniciales; cámbialas al entrar |

Solo se usan si todavía no existe el usuario dueño: cambiarlas después no cambia las contraseñas ya creadas.

## Secretos del CRM (GENERADOS)

| Variable | Qué es |
|---|---|
| `JWT_SECRETO` | Firma de las sesiones (mínimo 16 caracteres) |
| `CIFRADO_CLAVE` | Cifra los datos personales (exactamente 64 caracteres hexadecimales) |
| `HMAC_CLAVE` | Huella para buscar por teléfono o documento sin descifrar (64 hex) |
| `AGENTE_TOKEN_SERVICIO` | Token con el que el agente llama a la API interna del CRM (mínimo 32 caracteres; el mismo en los dos) |

**Si pierdes `CIFRADO_CLAVE` o `HMAC_CLAVE`, los datos cifrados ya no se pueden leer.** Guárdalas junto con tus copias
de seguridad.

## Bases de datos y colas (GENERADAS)

`POSTGRES_PASSWORD` (superusuario), `CRM_DB_PASSWORD`, `AGENTE_DB_PASSWORD`, `EVOLUTION_DB_PASSWORD`,
`CHATWOOT_DB_PASSWORD`, `REDIS_PASSWORD` y `AGENTE_CLAVE_COLA` (cifra lo que viaja por la cola de turnos del agente).
Cada servicio tiene su rol y su base, así que ninguno ve la de otro.
`CRM_DATABASE_URL` (opcional) hace que la API y el worker se conecten con un rol sin superusuario; déjala vacía salvo
que sepas por qué.

## Modelo de lenguaje (perfil completo)

| Variable | Qué es |
|---|---|
| `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Clave de cada proveedor; basta una. Solo las conoce el gateway (LiteLLM), no el agente |
| `LLM_PROVEEDOR` | Proveedor principal: `deepseek`, `anthropic`, `openai` o `gemini` |
| `LLM_RESPALDO` | Proveedores de respaldo, separados por coma (opcional) |
| `LLM_MODELO` | Alias que sirve el gateway al agente (`agente`) |
| `LLM_TOKENS_DIA` | Tope diario de tokens del agente (2 000 000) |
| `LITELLM_MASTER_KEY` | GENERADO. Clave maestra del gateway (empieza por `sk-`) |
| `LLM_MODELO_DEEPSEEK`, `LLM_MODELO_ANTHROPIC`, `LLM_MODELO_OPENAI`, `LLM_MODELO_GEMINI` | Modelo concreto de cada proveedor (descomenta para cambiarlo; los valores por defecto están en `docker-compose.yml`) |
| `LLM_PENSAMIENTO_ANTHROPIC`, `LLM_RAZONAMIENTO_OPENAI`, `LLM_RAZONAMIENTO_GEMINI` | Esfuerzo de razonamiento de cada modelo (opcionales, ver `docker-compose.yml`) |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | Notas de voz con ElevenLabs (opcional) |

Ver [inteligencia-artificial.md](inteligencia-artificial.md).

## Agente de IA (perfil completo)

| Variable | Qué es |
|---|---|
| `AGENTE_BANDEJAS` | Ids de las bandejas de Chatwoot donde responde la IA, separados por coma. Vacía = todas. `configurar.sh` la deja en la bandeja creada |
| `AGENTE_HORARIO_IA` | Horario en que responde la IA (`24-7` por defecto) |
| `AGENTE_RAFAGA_ESPERA_S` | Segundos de silencio antes de responder, para agrupar mensajes seguidos (3). `0` = responde a cada mensaje |
| `AGENTE_RAFAGA_TOPE_S` | Tope de espera desde el primer mensaje (15) |
| `AGENTE_VISION` | `apagado` o `encendido`: que la IA entienda las fotos que envían (usa más tokens) |
| `AGENTE_VOZ` | `apagado`, `panel` o `produccion`: notas de voz (necesita `ELEVENLABS_*`) |
| `AGENTE_SANDBOX` | `1` habilita el sandbox de pruebas (`ops/sandbox`). Vacío en producción |

El agente tiene más interruptores finos (seguimiento, agenda, biblioteca de audios, traspasos...), todos con valores por
defecto seguros; búscalos con `grep AGENTE_ docker-compose.yml`.

## Chatwoot (perfil completo)

| Variable | Qué es |
|---|---|
| `CHATWOOT_IDIOMA` | Idioma de Chatwoot y de Evolution |
| `NEGOCIO_NOMBRE` | Nombre del negocio (nombre de la cuenta de Chatwoot) |
| `CHATWOOT_ADMIN_EMAIL`, `CHATWOOT_ADMIN_NOMBRE` | Administrador humano de Chatwoot |
| `CHATWOOT_ADMIN_PASSWORD` | GENERADO |
| `CHATWOOT_BANDEJA_NOMBRE` | Nombre de la bandeja que se crea por defecto |
| `CHATWOOT_FORCE_SSL` | `true` cuando Chatwoot se sirve solo por HTTPS |
| `CHATWOOT_SECRET_KEY_BASE`, `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`, `ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY`, `ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT` | GENERADOS. Claves propias de Chatwoot |
| `CHATWOOT_CORREO_REMITENTE`, `CHATWOOT_SMTP_DIRECCION`, `CHATWOOT_SMTP_PUERTO`, `CHATWOOT_SMTP_USUARIO`, `CHATWOOT_SMTP_CLAVE` | Correo saliente de Chatwoot (opcional) |
| `CHATWOOT_IMAGEN` | Imagen de Chatwoot (por defecto `chatwoot/chatwoot:v4.17.1-ce`) |
| `CHATWOOT_CUENTA_ID`, `CHATWOOT_INBOX_ID`, `CHATWOOT_TOKEN`, `CHATWOOT_TOKEN_ENVIO`, `CHATWOOT_TOKEN_LECTURA`, `CHATWOOT_USUARIOS_TECNICOS`, `CHATWOOT_EQUIPO_RECEPCION_ID`, `CHATWOOT_EQUIPO_ESCALADO_ID`, `CHATWOOT_BANDEJAS_CRM`, `CHATWOOT_BOT_TOKEN` | CONFIGURAR. Los escribe `ops/chatwoot/configurar.sh`: cuenta, bandeja, tokens de los usuarios técnicos, equipos y bot |
| `CHATWOOT_BOT_SECRETO` | GENERADO. Con él Chatwoot firma los webhooks del agent bot hacia el agente |
| `CRM_CHATWOOT_WEBHOOK_SECRETO` | CONFIGURAR. Con él Chatwoot firma el webhook de etiquetas hacia el CRM |

## Evolution API y simulador

| Variable | Qué es |
|---|---|
| `AUTHENTICATION_API_KEY` | GENERADA. Clave de la API de Evolution (la usa el CRM para conectar números por QR) |
| `EVOLUTION_NOMBRE_DISPOSITIVO` | Nombre con el que aparece el dispositivo vinculado en el celular |
| `EVOLUTION_CHATWOOT_TOKEN` | CONFIGURAR. Token que usa Evolution para crear la bandeja y escribir mensajes en Chatwoot |
| `EVOLUTION_IMAGEN`, `EVOLUTION_URL_PUBLICA` | Imagen (para cambiar de versión) y URL pública (solo si va en otro servidor) |
| `SIMULADOR_CLAVE`, `SIMULADOR_APP_SECRET`, `SIMULADOR_VERIFY_TOKEN` | GENERADOS. Clave de la página del simulador (usuario `simulador`) y secretos que imitan los de una app de Meta |
| `SIMULADOR_PHONE_NUMBER_ID`, `SIMULADOR_WABA_ID`, `SIMULADOR_NUMERO` | Identificadores ficticios del simulador (opcionales) |

## Interruptores del CRM (`CRM_*`)

Todo lo que envía algo fuera de la plataforma **nace apagado**. Casi todas estas variables aceptan tres valores:

| Valor | Efecto |
|---|---|
| `apagado` | Apagado, aunque alguien lo encienda en el panel (es un freno del servidor) |
| `panel` (o vacío) | Manda el CRM: lo enciende y apaga quien administra, desde la pantalla de su módulo |
| `encendido` | Encendido en el servidor |

Cada una tiene su explicación completa en [`.env.example`](../.env.example). Resumen por tema:

| Tema | Variables |
|---|---|
| Pipeline | `CRM_PIPELINE_ACCIONES`, `CRM_PIPELINE_AUTO`, `CRM_PIPELINE_WEBHOOK_SECRETO` (firma de webhooks de las acciones), `CRM_PIPELINE_CHATWOOT`, `CRM_PIPELINE_CHATWOOT_EQUIPOS`, `CRM_DISPARADORES` |
| Chatwoot en el panel | `CRM_IA_CONTINUA`, `CRM_FICHA_CHATWOOT`, `CRM_FICHA_LLENAR_IA`, `CRM_BANDEJA_CARPETAS`, `CRM_CHATWOOT_TECNICOS`, `CRM_CHATWOOT_BD_ACCESOS`, `CRM_ALTA_DESDE_CHATWOOT`, `CRM_ACCIONES_ETIQUETA`, `CRM_ACCIONES_ETIQUETA_BANDEJAS`, `CRM_ETIQUETAS_TEMPERATURA` y sus frenos |
| Líneas de WhatsApp | `CRM_NUMEROS_QR`, `CRM_NUMEROS_QR_USUARIOS`, `CRM_NUMEROS_QR_MAX`, `CRM_NUMEROS_QR_ABANDONO_MIN`, `CRM_NUMEROS_OFICIALES`, `CRM_BANDEJAS_IA`, `CRM_INTERRUPTORES_IA` |
| Plantillas de WhatsApp (Meta) | `MEJORAS_PLANTILLAS_META`, `META_WABA_ID`, `META_TOKEN_PLANTILLAS`, `META_GRAPH_VERSION`, `CRM_PLANTILLAS_BANDEJAS` |
| Campañas | `CRM_ENVIO_CAMPANAS` (envío real), `CRM_ENVIO_CAMPANAS_BANDEJA`, `..._TOPE_DIARIO`, `..._LOTE`, `..._POR_MINUTO`, `..._EN_PARALELO`, `..._FRENO_IA`, `..._COSTO_MENSAJE`, `..._PRESUPUESTO_MES`, `..._MONEDA`, `CRM_BAJA_CAMPANAS_*` (palabras de baja), `CRM_CARGA_BASE`, `CRM_METRICAS_CAMPANAS_*`, `CRM_ENTREGAS_CAMPANAS*`, `CRM_EXCLUSION_YA_GESTIONADO` |
| Leads y clientes | `CRM_RECALCULO_PERIODICO`, `CRM_POSIBLES_CLIENTES`, `CRM_VIGILANCIA_TRASPASOS`, `CRM_VIGILANCIA_TRASPASOS_MINUTOS`, `CRM_BUSQUEDA_MEMORIA_MIN`, `CRM_ATRIBUCION_ANUNCIOS`, `CRM_EMBUDO_CORTE_AGENDAR_ASESORIA` |
| Agenda | `CRM_RECORDATORIO_CITA`, `CRM_RECORDATORIO_HORAS` (horas antes de cada recordatorio, por defecto `48,24,3`), `CRM_RECORDATORIO_TIPOS` (tipos de cita con recordatorio, por defecto `asesoria`), `CRM_CONFIRMACION_CITA`, `CRM_CONFIRMACION_PROFESIONAL` y sus variables, `CRM_AGENDA_IA_CITA_AGENDADA`, `CRM_AGENDA_IA_LLENAR_FICHA` |
| Documentos | `CRM_ALARMAS_DOCUMENTALES`, `CRM_DOCUMENTAL_CHATWOOT_CONVERSACION` |
| Instagram y Facebook | `CRM_REDES_DM`, `CRM_REDES_BOT`, `CRM_REDES_COMENTARIOS` (`apagado`, `sombra` o `encendido`), `CRM_META_APP_SECRETO`, `CRM_META_TOKEN_VERIFICACION`, `CRM_META_TOKEN_PAGINA`, `CRM_META_PAGINA_ID`, `CRM_META_INSTAGRAM_ID`, `CRM_META_GRAPH_VERSION` |
| Meta CAPI (conversiones) | `CRM_META_CAPI` (`apagado`, `prueba`, `encendido`), `CRM_META_CAPI_PAGINA_URL`, `CRM_META_CAPI_PAGINA_SECRETO`, `CRM_META_CAPI_PRUEBA_CONTACTOS`, `CRM_META_CAPI_TEST_CODE`, `CRM_META_CAPI_RETORNO` |
| Claves y proveedores | `CRM_CLAVES_LLAVE_PUBLICA` (permite cargar claves de API desde el panel, cifradas con esta llave pública), `CRM_PROVEEDORES_PERMITIDOS`, `CRM_CLAVES_PAGO_URL_*` (enlaces de recarga de saldo que se muestran en el panel), `CRM_SONDA_LLM_URL`, `CRM_SONDA_API_URL` |
| Seguridad | `CRM_MFA_OBLIGATORIA`, `CRM_MFA_OBLIGATORIA_DESDE` (verificación en dos pasos obligatoria; lo normal es configurarla en el panel, en Equipo), `CRM_TOKEN_RESPALDO`, `CRM_DATABASE_URL` |
| Instalación | `CRM_MULTICUENTA` (`encendido` permite varios negocios en una misma instalación) |

Mercado Pago, Google Ads y la copia de seguridad externa no usan variables: se configuran desde el panel, en
**Conexiones**, y sus claves se guardan cifradas.

## Variables internas que no debes tocar

`DATABASE_URL`, `REDIS_URL`, `CORS_ORIGEN`, `PORT`, `CHATWOOT_URL`, `LLM_URL` y similares las arma
`docker-compose.yml` para la red interna de Docker. Solo las fijarías corriendo los servicios fuera de Docker.
