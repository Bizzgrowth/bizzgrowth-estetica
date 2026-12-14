-- Seguimiento si no responde. Si el cliente no contesta a la última
-- respuesta de la IA, se le escribe UNA vez (entre 3 y 22 horas después y en horario de chat). Una fila por conversación:
-- `sombra` = se habría escrito (AGENTE_SEGUIMIENTO=sombra, no se envía nada); `enviado` = se le escribió; `omitido` =
-- justo antes de enviar, Chatwoot dijo que ya no tocaba (respondió, la tomó una persona, ia-apagada…).
-- Sin texto del cliente; el del seguimiento es fijo (seguimiento.ts). Se borra con la conversación.
CREATE TABLE IF NOT EXISTS seguimientos (
  chatwoot_conversacion_id bigint PRIMARY KEY REFERENCES conversaciones ON DELETE CASCADE,
  modo varchar(10) NOT NULL CHECK (modo IN ('sombra', 'enviado', 'omitido')),
  motivo varchar(80),
  respuesta_chatwoot_id bigint,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
