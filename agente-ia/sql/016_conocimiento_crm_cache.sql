-- H-09 (decisión del responsable, 16-nov-2026): el agente con IA toma el conocimiento del negocio SOLO del CRM
-- (`/api/interno/agente/catalogo/*`, `negocio`, `reglas`). Aquí queda la última respuesta buena de cada consulta, para
-- seguir con ella si el CRM no responde, también tras un reinicio (como `config_ia_cache`, 015). `clave`: el tipo de
-- consulta y un hash de lo consultado (lo que escribió el modelo no queda en claro). `cuerpo`: lo que respondió el CRM
-- (datos publicados del negocio; sin datos de clientes ni del equipo). El agente borra lo no renovado en 90 días.
CREATE TABLE IF NOT EXISTS conocimiento_crm_cache (
  clave       varchar(80) PRIMARY KEY,
  tipo        varchar(20) NOT NULL,
  cuerpo      jsonb NOT NULL,
  guardada_en timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(cuerpo::text) <= 131072)
);
CREATE INDEX IF NOT EXISTS conocimiento_crm_cache_guardada ON conocimiento_crm_cache (guardada_en);
