-- ANUNCIO: el anuncio de Meta por el que llegó la conversación.
--
-- Meta manda el anuncio («clic a WhatsApp») en `referral` del PRIMER mensaje y Chatwoot lo guarda en
-- `content_attributes.referral` de ese mensaje: los turnos siguientes no lo traen. Se guarda aquí en cuanto llega
-- (antes de la ráfaga) para que el modelo, el interés y los atributos de Chatwoot (`anuncio`, `anuncio_id`) lo conozcan
-- en toda la conversación.
--
-- `anuncio`: lo que es texto del negocio y del anuncio, nada del cliente (src/turnos/anuncio.ts, `Anuncio`):
-- titular, texto, bienvenida, id (source_id), url (source_url), tipo (source_type) y medio (media_type). NUNCA
-- `ctwa_clid` (identifica el clic de esa persona) ni los enlaces del CDN de Meta: se quitan al leer el evento.
-- NULL: no se conoce ninguno.
-- `anuncio_buscado`: ya se miró el historial de Chatwoot (o llegó con el webhook); una conversación que ya existía sin
-- él se mira UNA vez. Aditiva e idempotente: el código anterior no la lee y correrla otra vez no cambia nada.
ALTER TABLE conversaciones ADD COLUMN IF NOT EXISTS anuncio jsonb;
ALTER TABLE conversaciones ADD COLUMN IF NOT EXISTS anuncio_buscado boolean NOT NULL DEFAULT false;
