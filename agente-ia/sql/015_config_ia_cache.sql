--: la última configuración publicada que el agente
-- leyó del CRM (`GET /api/interno/agente/ia` y el índice de `ia/servicios`), para seguir con ella si el CRM no responde,
-- también tras un reinicio. Una sola fila. Sin datos de clientes ni del equipo (el contrato no los incluye).
CREATE TABLE IF NOT EXISTS config_ia_cache (
  id          smallint PRIMARY KEY CHECK (id = 1),
  cuerpo      jsonb NOT NULL,
  indice      jsonb,
  etag        varchar(200),
  guardada_en timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(cuerpo::text) <= 262144)
);
