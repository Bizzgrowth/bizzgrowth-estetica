-- la bandeja de Chatwoot (inbox_id) de cada conversación, guardada al procesar cada turno
-- (el webhook la trae). El seguimiento y la visibilidad de la agenda (turnos/seguimiento.ts) filtran por las bandejas
-- permitidas EN EL SQL de candidatas: las esperas de otras bandejas ya no ocupan el tope de la vuelta ni cuestan lecturas
-- de Chatwoot. Las filas anteriores quedan con NULL y se resuelven leyendo Chatwoot, sin contar para el tope.
ALTER TABLE conversaciones ADD COLUMN IF NOT EXISTS inbox_id bigint;
