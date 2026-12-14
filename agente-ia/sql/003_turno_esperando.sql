-- orden de los mensajes que esperan.
--
-- `esperando`: el mensaje llegó mientras otro de la misma conversación seguía
-- con el modelo (o un mensaje anterior seguía esperando). Antes no quedaba
-- rastro (se deshacía el INSERT) y, con dos o más en espera, el que despertaba
-- primero se respondía primero: A, C, B. Ahora la fila queda `esperando`
-- (sin texto: solo ids y fecha) y un mensaje posterior espera a los
-- anteriores que siguen así. Pasados 2 minutos deja de bloquear; si se
-- quedara para siempre, la poda la cierra (`fallido`, motivo `atascado`).
ALTER TABLE turnos DROP CONSTRAINT turnos_estado_check;
ALTER TABLE turnos ADD CONSTRAINT turnos_estado_check
  CHECK (estado IN ('esperando', 'decidido', 'redactando', 'enviando', 'enviado', 'escalado', 'omitido', 'incierto', 'fallido'));
