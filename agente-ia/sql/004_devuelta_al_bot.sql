-- cuándo volvió la conversación al bot.
--
-- Una persona resuelve la conversación (o la devuelve a «pending») y la
-- cliente escribe otra vez en los 5 minutos de la ráfaga: los mensajes de
-- antes de la devolución no pueden volver a disparar un aviso de riesgo vital
-- (ya lo atendió una persona). El turno descarta de la ráfaga lo anterior a
-- esta marca. Solo una fecha; nada del texto del cliente.
ALTER TABLE conversaciones ADD COLUMN IF NOT EXISTS devuelta_al_bot_en timestamptz;
