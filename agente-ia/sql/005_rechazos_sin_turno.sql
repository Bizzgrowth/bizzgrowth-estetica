-- Plan de Chatwoot H5 (12-oct-2026): avisos de «WhatsApp rechazó la respuesta»
-- que no encontraron su turno y se pasaron a personas igual. Solo ids y fecha
-- (nada del texto): un segundo aviso del mismo mensaje no deja otra nota. La
-- poda los borra con la misma retención que los turnos.
CREATE TABLE IF NOT EXISTS rechazos_sin_turno (
  chatwoot_mensaje_id bigint PRIMARY KEY,
  chatwoot_conversacion_id bigint NOT NULL,
  avisado_en timestamptz NOT NULL DEFAULT now()
);
