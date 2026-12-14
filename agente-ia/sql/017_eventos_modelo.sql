-- Nota: los eventos del proveedor del modelo de las últimas 24 h (fallos por motivo, respaldos y la
-- hora del último que respondió), para que Supervisión › Conexiones del CRM vea el saldo agotado o los respaldos aunque el
-- agente se haya reiniciado (src/llm/selector-proveedor.ts, `AlmacenEventosModeloPg`). Sin datos de clientes ni de la
-- petición: proveedor, tipo, motivo y hora. El propio agente borra lo de más de 2 días.
CREATE TABLE IF NOT EXISTS eventos_modelo (
  id        bigserial PRIMARY KEY,
  en        timestamptz NOT NULL DEFAULT now(),
  proveedor varchar(12) NOT NULL CHECK (proveedor IN ('deepseek', 'anthropic', 'openai', 'gemini')),
  tipo      varchar(10) NOT NULL CHECK (tipo IN ('fallo', 'respaldo', 'respondio')),
  motivo    varchar(10) CHECK (motivo IS NULL OR motivo IN ('red', 'tiempo', 'servidor', 'limite', 'saldo', 'clave', 'otro')),
  CHECK ((tipo = 'fallo') = (motivo IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS eventos_modelo_en ON eventos_modelo (en);
