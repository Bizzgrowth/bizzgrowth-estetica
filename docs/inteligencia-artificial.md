# Inteligencia artificial

El agente de IA atiende por WhatsApp, Instagram y Facebook: responde dudas con lo que sabe de tu negocio, ofrece servicios
y precios, recoge los datos de la persona, aparta citas para que alguien las confirme y pasa el chat a una persona cuando
hace falta. Vive en la carpeta `agente-ia/` y corre en el perfil `completo`.

## Cómo funciona un turno

1. Un cliente escribe. Chatwoot avisa al agente (agent bot).
2. El agente espera unos segundos por si el cliente manda varios mensajes seguidos (`AGENTE_RAFAGA_ESPERA_S`) y los junta.
3. Arma el contexto: la configuración y el conocimiento que tú editaste en el CRM, el historial de la conversación y la
   ficha del cliente.
4. Llama al modelo a través de **LiteLLM**. El modelo puede usar herramientas: consultar servicios, precios y horarios,
   ver huecos de agenda, guardar datos de la persona, pasar la conversación a una persona.
5. Un revisor valida la respuesta (que no invente precios, no prometa lo que no puede, no filtre datos, no obedezca
   intentos de «jailbreak») antes de enviarla por Chatwoot.

Hay límites de abuso por conversación, un tope diario de tokens (`LLM_TOKENS_DIA`) y un interruptor general para
pausar la IA.

## Proveedores de modelos (LiteLLM)

Entre el agente y los proveedores hay una pasarela, **LiteLLM** (servicio `llm`, configurada en `ops/litellm/config.yaml`).
El agente no conoce tus claves; solo las ve la pasarela. Así cambiar de proveedor no toca el código.

| Proveedor | Clave en `.env` | Modelo por defecto |
|---|---|---|
| DeepSeek | `DEEPSEEK_API_KEY` | `deepseek/deepseek-flash` |
| Anthropic | `ANTHROPIC_API_KEY` | `anthropic/claude-haiku-5-5` |
| OpenAI | `OPENAI_API_KEY` | `openai/gpt-6-luna` |
| Gemini | `GEMINI_API_KEY` | `gemini/gemini-3.6-flash` |

Para cambiar:

1. Escribe al menos una clave en `.env`.
2. Elige el principal con `LLM_PROVEEDOR` (y, si quieres, `LLM_RESPALDO=anthropic,openai`).
3. Para usar otro modelo del mismo proveedor, fija `LLM_MODELO_<PROVEEDOR>` (por ejemplo
   `LLM_MODELO_OPENAI=openai/<nombre-del-modelo>`).
4. Recrea: `docker compose --profile completo up -d --force-recreate llm agente`.

Los nombres de modelo cambian con el tiempo: consulta la documentación del proveedor para el que elijas. Una vez que el
CRM está en marcha, la lista de proveedores, su orden y el modelo de cada uno también se manejan desde el panel, en
**Inteligencia artificial › Proveedores y claves** y **Modelo y protección**, y se aplican al instante; el `.env` solo
sirve de respaldo. `CRM_PROVEEDORES_PERMITIDOS` fija el techo de proveedores autorizados.

Las claves de los proveedores también se pueden cargar desde el panel (sin tocar el servidor) si configuras
`CRM_CLAVES_LLAVE_PUBLICA`; ver [configuracion.md](configuracion.md).

## Cambiar lo que dice y sabe la IA desde el CRM

Todo el comportamiento de la IA se edita en el panel, en **Inteligencia artificial**, sin programar:

| Sección | Para qué |
|---|---|
| Comportamiento | Tono, forma de tratar al cliente, reglas y límites; cuándo responde (horarios) |
| Datos del negocio | Nombre, dirección, cómo llegar y teléfono que dice la IA |
| Conocimiento del negocio | Lo que la IA sabe: preguntas frecuentes, políticas, información de tus servicios |
| Servicios y promociones | Se editan en sus módulos (**Servicios**, **Promociones**); la IA los consulta y no inventa |
| Mensajes fijos | Textos que la IA escribe siempre igual y cómo pide cada dato |
| Material para enviar | PDFs, enlaces e imágenes que la IA puede mandar |
| Voz y fotos | Notas de voz y que entienda fotos |
| Protocolos, Responsables y Alertas al turno | A quién avisar cuando hay un caso delicado, una urgencia o una queja |
| Preguntas sin respuesta | Lo que los clientes preguntaron y la IA no supo: respóndelo una vez y queda aprendido |
| Asistente de documentos | Permite «Preguntar a la IA» dentro del módulo Documentos |
| Respuestas rápidas de Chatwoot | Los textos que tu equipo inserta con «/»; se sincronizan con Chatwoot |
| Probar | Chatea con la IA como si fueras un cliente, sin enviar nada real |
| Qué ve la IA / Qué hizo la IA | Ver exactamente el contexto que recibe y su registro de acciones, turno a turno |
| Historial de versiones | Volver a una versión anterior de la configuración |

Algunas secciones trabajan con **borrador**: cambias, pruebas en «Probar» y **publicas**; otras aplican al instante. El
panel lo indica en cada sección.

Receta mínima para un negocio nuevo:

1. **Datos del negocio**: nombre, dirección, teléfono.
2. **Servicios**: crea tus servicios con descripción y precio de referencia.
3. **Conocimiento del negocio**: pega tus preguntas frecuentes y políticas.
4. **Comportamiento**: define el tono y qué quieres que haga la IA (informar, calificar, agendar).
5. **Probar**: escribe como cliente y corrige. Revisa «Qué ve la IA» si algo sale raro.
6. Publica y activa la bandeja (`./ops/chatwoot/configurar.sh --bandeja ...`).

En el código solo hay las herramientas del agente y las protecciones; su personalidad y su conocimiento no están escritos
ahí.

## Voz y fotos

- **Notas de voz**: el agente puede responder con audio (ElevenLabs). Necesita `ELEVENLABS_API_KEY` y
  `ELEVENLABS_VOICE_ID`, y `AGENTE_VOZ=panel` (se activa desde el panel) o `produccion`. Transcribir las notas de voz que
  envía el cliente tiene su propio interruptor, `AGENTE_VOZ_TRANSCRIPCION`, apagado por defecto: encendido, ese audio
  viaja a ElevenLabs.
- **Fotos**: con `AGENTE_VISION=encendido` la IA entiende imágenes (comprobantes, fotos del cliente). Gasta más tokens.

## Costos

El CRM no cobra por la IA; pagas directamente al proveedor del modelo (y a ElevenLabs si usas voz). Para controlarlo:

- `LLM_TOKENS_DIA`: tope diario de tokens; al alcanzarlo, el agente no hace más llamadas al modelo ese día.
- Un modelo «flash» o «haiku» suele bastar para atención; reserva modelos grandes para casos especiales.
- La ráfaga (`AGENTE_RAFAGA_ESPERA_S`) junta mensajes seguidos y ahorra llamadas.
- Las fotos y las notas de voz cuestan más que el texto: enciéndelas solo si las necesitas.
- El panel muestra el saldo de los proveedores que lo permiten y el consumo en **Conexiones** y en
  **Inteligencia artificial › Proveedores y claves**; `CRM_CLAVES_PAGO_URL_*` define los enlaces para recargar.
- Ver el gasto por proveedor en su propio panel (DeepSeek, Anthropic, OpenAI, Google AI Studio, ElevenLabs).

## Privacidad

Los mensajes del cliente salen al proveedor del modelo que elijas: lee sus condiciones. El agente seudonimiza los datos
personales antes de enviarlos cuando es posible (nombre y teléfono no necesitan viajar al modelo). Los datos del CRM se
guardan cifrados; las solicitudes de datos de los clientes se gestionan en **Inteligencia artificial › Solicitudes de datos**. Revisa las leyes de
protección de datos de tu país.

## Probar y evaluar el agente

- En el panel: **Inteligencia artificial › Probar**.
- Local con el modelo real: pon `AGENTE_SANDBOX=1` y corre `node ops/sandbox/servidor.mjs` → http://localhost:4180
  (chat de práctica que nunca sale a WhatsApp).
- Pruebas automáticas del agente: `agente-ia/test/` (ver [pruebas.md](pruebas.md)); evaluación con modelo real:
  `npm run eval:modelo` en `agente-ia/`.
