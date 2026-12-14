# Chatwoot: la bandeja del equipo

[Chatwoot](https://www.chatwoot.com/) es donde tu equipo ve y contesta las conversaciones de WhatsApp, Instagram y
Facebook. Bizzgrowth CRM lo usa **sin modificarlo** (imagen oficial `chatwoot/chatwoot`, versión fijada en
`CHATWOOT_IMAGEN`) y se conecta por su API, su *agent bot* y sus webhooks. Corre en el perfil `completo`, con su propio
PostgreSQL y Redis.

## Cómo encaja

```
Cliente → Chatwoot (bandeja) → agent bot → agente-ia → responde por Chatwoot
                    │                          │
                    └── webhook de etiquetas ──┴──▶ CRM (API)   ◀── pestañas del CRM dentro de Chatwoot
```

- **Agent bot.** Chatwoot le entrega al agente de IA cada mensaje de las bandejas que atiende. Si la IA decide pasar a una
  persona, deja una nota interna, etiqueta la conversación y la asigna al equipo; entonces la toma el equipo.
- **Etiquetas.** Marcan el estado de cada conversación (por ejemplo `ia-agendando`, `ia-apagada`, `recordatorio-cita`). Un
  webhook de Chatwoot avisa al CRM cuando cambian, y el CRM puede mover el lead en el pipeline o disparar acciones.
- **Pestañas del CRM.** El script registra en Chatwoot un pequeño cargador (`<PANEL_URL>/chatwoot/cargador.js`) que añade
  funciones del CRM dentro de Chatwoot: pipeline, ficha del contacto («Datos de la persona»), «IA en este chat»,
  respuestas y prompt de la IA, campañas, etiquetas y claves, y los botones **Números por QR** y **Números oficiales**.
  Son archivos de `frontend-crm/public/chatwoot/`.

## Configurar: `ops/chatwoot/configurar.sh`

`instalar.sh --completo` ya lo ejecuta. Es idempotente: puedes volver a correrlo cuando quieras.

```bash
./ops/chatwoot/configurar.sh                      # configuración inicial
./ops/chatwoot/configurar.sh --bandeja "Ventas"   # que el agente y el CRM atiendan esa bandeja (id o nombre exacto)
./ops/chatwoot/configurar.sh --sin-reiniciar      # no recrea api, worker ni agente al terminar
```

Deja listo:

1. La cuenta de Chatwoot (con `NEGOCIO_NOMBRE`) y el administrador (`CHATWOOT_ADMIN_EMAIL` / `CHATWOOT_ADMIN_PASSWORD`).
2. Una bandeja por defecto (`CHATWOOT_BANDEJA_NOMBRE`).
3. El *agent bot* hacia el agente de IA, con su secreto (`CHATWOOT_BOT_SECRETO`).
4. Los equipos **Atención** (donde caen los chats que escala la IA) y **Recepción** (respuestas a recordatorios y
   confirmaciones de citas).
5. Las etiquetas que usan la IA y el CRM.
6. Los usuarios técnicos que usan el CRM y el agente para leer y enviar (sin tokens en pantalla).
7. El webhook de etiquetas hacia el CRM, firmado con `CRM_CHATWOOT_WEBHOOK_SECRETO`.
8. Las pestañas del panel dentro de Chatwoot.
9. Escribe en `.env`: `CHATWOOT_INBOX_ID`, `CHATWOOT_TOKEN`, `CHATWOOT_TOKEN_ENVIO`, `CHATWOOT_TOKEN_LECTURA`,
   `CHATWOOT_USUARIOS_TECNICOS`, `CHATWOOT_EQUIPO_*`, `CHATWOOT_BOT_TOKEN`, `AGENTE_BANDEJAS`, `CRM_BANDEJAS_IA`,
   `CHATWOOT_BANDEJAS_CRM`, `CRM_CHATWOOT_WEBHOOK_SECRETO`, `EVOLUTION_CHATWOOT_TOKEN` y `CRM_CHATWOOT_TECNICOS`.
   Los tokens nunca se imprimen.

Después recrea `api`, `worker` y `agente` para que lean los valores nuevos (a menos que uses `--sin-reiniciar`).

## Conectar canales

Cada canal es una **bandeja** de Chatwoot:

- WhatsApp por QR o por la API de Meta: [whatsapp.md](whatsapp.md).
- Instagram y Facebook: Configuración › Bandejas › Añadir bandeja. Luego, para que la IA y el CRM la atiendan:
  `./ops/chatwoot/configurar.sh --bandeja "<nombre>"`.

`AGENTE_BANDEJAS` define en qué bandejas contesta la IA (vacía = todas). `CRM_BANDEJAS_IA` lista las bandejas con
interruptor de IA en Chatwoot. En cada chat, el botón **IA en este chat** enciende o apaga la IA solo para esa
conversación.

## Entrar a Chatwoot y a los permisos

- Chatwoot: `CHATWOOT_URL_PUBLICA` (por defecto http://localhost:3010), usuario `CHATWOOT_ADMIN_EMAIL`.
- Las personas del equipo se crean en Chatwoot como agentes. En el CRM, **Equipo** define los roles y permisos de cada persona, y el
  vínculo con su usuario de Chatwoot se hace en el pipeline de asesoras; lo que ve y puede hacer en las pestañas depende
  de su rol.
- Las funciones nativas de Chatwoot que no pasan por el CRM (Bots, Macros, Automatización, Captain...) solo las ven los
  administradores incluidos en `CRM_CHATWOOT_TECNICOS`.

## Problemas comunes

| Síntoma | Qué mirar |
|---|---|
| El agente no responde | `docker compose logs agente`; que `AGENTE_BANDEJAS` incluya la bandeja; que haya una clave de modelo y el servicio `llm` esté sano |
| Chatwoot no abre en `localhost` | `docker compose ps`; el primer arranque tarda unos minutos mientras prepara su base (`chatwoot-preparar`) |
| Las pestañas del CRM no aparecen | Corre otra vez `configurar.sh`; revisa que `PANEL_URL` sea accesible desde el navegador |
| Tras `docker compose down -v` nada coincide | Borraste los datos de Chatwoot: vuelve a correr `configurar.sh` |
| Subir de versión | Cambia `CHATWOOT_IMAGEN` en `.env` y revisa las notas de versión de Chatwoot antes |
