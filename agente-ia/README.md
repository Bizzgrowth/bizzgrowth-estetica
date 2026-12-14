# agente-ia

El agente de inteligencia artificial de Bizzgrowth CRM: atiende por WhatsApp, Instagram y Facebook a través de una bandeja
de Chatwoot, consulta y escribe en el CRM mediante su API interna y pasa la conversación a una persona cuando hace falta.
Es un servicio NestJS (TypeScript) con su propia base PostgreSQL (`agente`) y una cola en Redis.

Guía para usarlo: [../docs/inteligencia-artificial.md](../docs/inteligencia-artificial.md).

## Cómo funciona

1. Chatwoot entrega cada mensaje al agente (agent bot, firmado con `CHATWOOT_BOT_SECRETO`).
2. El mensaje entra en una cola cifrada (`AGENTE_CLAVE_COLA`); el agente espera a que el cliente termine de escribir y junta los
   mensajes seguidos.
3. Arma el contexto con la configuración que el negocio edita en el CRM (comportamiento, conocimiento, servicios, agenda).
4. Llama al modelo por la pasarela LiteLLM, con herramientas (consultar servicios, ver huecos de agenda, guardar datos,
   pasar a una persona).
5. Un revisor valida la respuesta antes de enviarla por Chatwoot.

La personalidad y el conocimiento **no** están en el código: se editan en el panel del CRM (Inteligencia artificial) y aplican
sin desplegar. En el código solo están las herramientas, las salvaguardas y el respaldo por defecto.

## Carpetas

| Carpeta | Qué hay |
|---|---|
| `src/turnos/` | El ciclo de un turno: recibir, decidir, contestar, traspaso, horario, antispam |
| `src/cerebro/` | Contexto, herramientas, reglas, ficha del cliente, catálogo, resumen del caso |
| `src/llm/` | Cliente del modelo, selector de proveedor, consumo y saldo, validación de salida |
| `src/abuso/`, `src/revisor/` | Protecciones: abuso, jailbreak, revisión de respuestas |
| `src/voz/`, `src/vision/` | Notas de voz (ElevenLabs) y comprensión de imágenes |
| `src/conocimiento/` | Búsqueda en el conocimiento del negocio |
| `src/integraciones/` | Chatwoot y CRM |
| `src/transparencia/`, `src/operacion/` | Qué ve y qué hizo la IA; operación |
| `sql/` | Migraciones de la base del agente |
| `evaluacion/` | Evaluaciones con y sin modelo real |
| `test/` | Pruebas |

## Variables

Todas se configuran en el `.env` de la raíz (ver [../docs/configuracion.md](../docs/configuracion.md) y
[../.env.example](../.env.example)). Las principales:

| Variable | Qué hace |
|---|---|
| `AGENTE_BANDEJAS` | Bandejas de Chatwoot donde responde (vacía = todas) |
| `AGENTE_HORARIO_IA` | Horario en que responde (`24-7`) |
| `AGENTE_RAFAGA_ESPERA_S` | Segundos de silencio antes de responder, para juntar mensajes seguidos. `0` = responde a cada mensaje |
| `AGENTE_RAFAGA_TOPE_S` | Tope de espera desde el primer mensaje |
| `AGENTE_VISION`, `AGENTE_VOZ` | Imágenes y notas de voz |
| `LLM_PROVEEDOR`, `LLM_RESPALDO`, `LLM_MODELO`, `LLM_TOKENS_DIA` | Modelo y tope de consumo |
| `AGENTE_SANDBOX` | Habilita el sandbox local de pruebas |

## Desarrollo y pruebas

```bash
npm ci
npm run build          # compila
npm test               # comprueba tipos y corre las pruebas (no necesitan Docker ni modelo)
npm run eval:recuperacion   # evalúa la búsqueda de conocimiento, sin modelo
npm run eval:modelo    # evalúa con un modelo real (gasta tokens)
```

Ejecutar solo un archivo: `node --import tsx --test test/<archivo>.test.ts`.
