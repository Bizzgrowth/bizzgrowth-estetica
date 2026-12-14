--: la traza de cada turno del agente, para «Qué hizo el agente»
-- del CRM. Seudonimizada: lo que el cliente escribió y lo que se le respondió, con los mismos marcadores que ve el modelo
-- ([DOC_1], [TEL_1]…); nunca los valores de sus datos. Retención corta: `AGENTE_TRAZAS_DIAS` (1 a 30, por defecto 30), la
-- borra el propio agente al escribir (`AlmacenTrazas`). Las de «Probar» no se guardan aquí: viven en la sesión de prueba.
CREATE TABLE IF NOT EXISTS trazas_turno (
  turno_id        varchar(80) PRIMARY KEY,
  conversacion_id varchar(40) NOT NULL,
  inicio          timestamptz NOT NULL DEFAULT now(),
  traza           jsonb NOT NULL,
  CHECK (octet_length(traza::text) <= 65536)
);
CREATE INDEX IF NOT EXISTS trazas_turno_conversacion ON trazas_turno (conversacion_id, inicio DESC);
CREATE INDEX IF NOT EXISTS trazas_turno_inicio ON trazas_turno (inicio);
