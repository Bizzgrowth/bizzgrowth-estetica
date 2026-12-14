-- Cerebro del negocio en el agente (14-oct-2026, decisión del responsable
-- del CRM): reglas (RB-nnn) y preguntas-respuesta (PR-nnn) en la misma
-- búsqueda de texto completo de (sql/002): `spanish` sobre `f_unaccent`,
-- peso A para nombres, sinónimos, título y formulaciones; peso B para el texto.
--
-- Se carga al arrancar desde conocimiento/cerebro/ (datos versionados) si
-- cambió su huella; si el cerebro no valida, la tabla se vacía y el agente
-- sigue como antes. Aquí no hay nada de clientes: son textos del negocio.
-- Lo DESEADO no se carga; lo POR CONFIRMAR se carga para reconocer el tema,
-- pero su texto nunca llega al modelo (src/conocimiento/redaccion-cerebro.ts).
CREATE TABLE IF NOT EXISTS cerebro_pieza (
  clave varchar(12) PRIMARY KEY,
  tipo varchar(10) NOT NULL CHECK (tipo IN ('regla', 'pregunta')),
  estado varchar(20) NOT NULL CHECK (estado IN ('VIGENTE', 'POR CONFIRMAR', 'CONTRADICTORIA')),
  titulo text NOT NULL,
  nombres text NOT NULL DEFAULT '',
  texto text NOT NULL DEFAULT '',
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('spanish', f_unaccent(nombres || ' ' || titulo)), 'A') ||
    setweight(to_tsvector('spanish', f_unaccent(texto)), 'B')
  ) STORED
);
CREATE INDEX IF NOT EXISTS cerebro_pieza_tsv ON cerebro_pieza USING gin (tsv);

-- Qué versión del cerebro está cargada (huella de los archivos).
CREATE TABLE IF NOT EXISTS cerebro_version (
  hash varchar(64) PRIMARY KEY,
  version varchar(40) NOT NULL,
  piezas integer NOT NULL,
  cargado_en timestamptz NOT NULL DEFAULT now()
);

-- Perfil por estado (14-oct-2026): la conversación ya dijo que es (o es para)
-- una menor de edad. Desde entonces el agente no registra datos ni la
-- autorización de la menor y no le pasa nada al modelo (protección de datos). Solo
-- la marca; nada del texto del cliente.
ALTER TABLE conversaciones ADD COLUMN IF NOT EXISTS menor_de_edad boolean NOT NULL DEFAULT false;
