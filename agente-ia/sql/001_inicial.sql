-- Base `agente` (ADR-018). Dueña única: el servicio agente-ia.
--
-- Minimización: aquí NO se guarda el texto de los mensajes de los clientes;
-- vive en Chatwoot. Se guarda el estado de cada conversación (lo que el motor
-- necesita recordar entre turnos) y la traza de cada turno (qué se decidió y
-- por qué). La única excepción es `turnos.respuesta_pendiente`: la respuesta
-- del propio agente mientras se envía, que se borra al terminar.

CREATE TABLE conversaciones (
  -- `display_id` de Chatwoot: el que usan su API y sus URLs.
  chatwoot_conversacion_id bigint PRIMARY KEY,
  persona_tipo varchar(10) CHECK (persona_tipo IN ('cliente', 'lead')),
  persona_id uuid,
  consentimiento varchar(10) NOT NULL DEFAULT 'pendiente'
    CHECK (consentimiento IN ('pendiente', 'aceptado', 'rechazado')),
  consentimiento_en timestamptz,
  -- Ya recibió el texto de identificación (y con él la primera petición de
  -- autorización de datos): no se repite.
  identificada boolean NOT NULL DEFAULT false,
  insistencias_precio integer NOT NULL DEFAULT 0,
  -- `bot`: responde el agente. `escalada`: la atienden personas hasta que
  -- Chatwoot la resuelva y vuelva a «pending».
  estado varchar(10) NOT NULL DEFAULT 'bot' CHECK (estado IN ('bot', 'escalada')),
  motivo_escalado varchar(60),
  creada_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE turnos (
  id uuid PRIMARY KEY,
  -- Llave de idempotencia: Chatwoot reentrega, y una reentrega no puede
  -- producir una segunda respuesta.
  chatwoot_mensaje_id bigint NOT NULL UNIQUE,
  chatwoot_conversacion_id bigint NOT NULL REFERENCES conversaciones ON DELETE CASCADE,
  -- decidido → enviando → enviado | escalado. omitido: no tocaba responder.
  -- incierto: un envío se interrumpió y no se sabe si llegó; se pasó a
  -- personas en vez de arriesgar una respuesta duplicada.
  estado varchar(10) NOT NULL
    CHECK (estado IN ('decidido', 'enviando', 'enviado', 'escalado', 'omitido', 'incierto', 'fallido')),
  motivo varchar(80),
  flags jsonb NOT NULL DEFAULT '[]',
  escalar boolean NOT NULL DEFAULT false,
  respuesta_pendiente text,
  respuesta_chatwoot_id bigint,
  recibido_en timestamptz NOT NULL DEFAULT now(),
  terminado_en timestamptz
);

CREATE INDEX turnos_por_fecha ON turnos (recibido_en);
CREATE INDEX turnos_por_conversacion ON turnos (chatwoot_conversacion_id, recibido_en);
