-- conocimiento para el agente y consumo del modelo.
--
-- Búsqueda de texto completo en español, sin proveedor de embeddings: el
-- conocimiento son unos cientos de fragmentos publicados y la búsqueda por
-- términos es exacta, explicable y gratis. Si la evaluación muestra que no
-- basta, se añade pgvector (la imagen ya lo trae; ADR-014).

CREATE EXTENSION IF NOT EXISTS unaccent;

-- `unaccent` no es IMMUTABLE y una columna generada lo exige: envoltura fija
-- con el diccionario explícito, que es lo que la hace determinista.
CREATE FUNCTION f_unaccent(texto text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, texto) $$;

CREATE TABLE conocimiento (
  id serial PRIMARY KEY,
  -- slug#seccion#n: estable entre cargas, sirve de cita en las trazas.
  clave varchar(200) NOT NULL UNIQUE,
  fuente varchar(120) NOT NULL,
  servicio varchar(160),
  area varchar(60),
  -- Cómo llama la gente al servicio («plan premium»): pesa como el nombre (N7).
  sinonimos text NOT NULL DEFAULT '',
  titulo varchar(300) NOT NULL,
  texto text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('spanish', f_unaccent(coalesce(servicio, '') || ' ' || sinonimos || ' ' || titulo)), 'A') ||
    setweight(to_tsvector('spanish', f_unaccent(texto)), 'B')
  ) STORED
);
CREATE INDEX conocimiento_tsv ON conocimiento USING gin (tsv);

-- Qué versión del conocimiento está cargada (hash del archivo versionado).
CREATE TABLE conocimiento_version (
  hash varchar(64) PRIMARY KEY,
  fuente varchar(120) NOT NULL,
  fragmentos integer NOT NULL,
  cargado_en timestamptz NOT NULL DEFAULT now()
);

-- Consumo del modelo por día (America/Bogota): tope diario y costo.
-- `llamadas`: peticiones al modelo (un turno puede hacer hasta 3).
-- `tokens_reservados`: lo apartado por los turnos que están llamando al
-- modelo ahora mismo. El tope se comprueba y se aparta en la misma sentencia
-- (INSERT … ON CONFLICT DO UPDATE … WHERE … RETURNING): dos turnos a la vez
-- no pueden pasar los dos por el último hueco. Al terminar el turno se libera
-- y se suma el consumo real.
CREATE TABLE consumo_llm (
  dia date PRIMARY KEY,
  llamadas integer NOT NULL DEFAULT 0,
  tokens_entrada bigint NOT NULL DEFAULT 0,
  tokens_salida bigint NOT NULL DEFAULT 0,
  tokens_reservados bigint NOT NULL DEFAULT 0
);

-- Quién redactó la respuesta del turno: para la evaluación.
ALTER TABLE turnos ADD COLUMN redactado_por varchar(10) NOT NULL DEFAULT 'reglas'
  CHECK (redactado_por IN ('reglas', 'modelo'));

-- Peticiones al modelo en este turno (0: no se le llamó). El tope por
-- conversación cuenta los turnos con alguna: una salida rechazada o un error
-- también llamaron al modelo. Y antes de enviar lo que pasó por el modelo se
-- vuelve a mirar el corte (la respuesta pudo tardar hasta 20 s).
ALTER TABLE turnos ADD COLUMN llamadas_modelo smallint NOT NULL DEFAULT 0;

-- `redactando`: el turno ya está decidido por el motor (con su respuesta de
-- respaldo guardada) y el modelo lo está redactando FUERA de la transacción
-- con candado (N6). Al terminar, una transacción corta lo pasa a `decidido`
-- solo si sigue `redactando`.
ALTER TABLE turnos DROP CONSTRAINT turnos_estado_check;
ALTER TABLE turnos ADD CONSTRAINT turnos_estado_check
  CHECK (estado IN ('decidido', 'redactando', 'enviando', 'enviado', 'escalado', 'omitido', 'incierto', 'fallido'));

-- Resumen del modelo para la nota privada al pasar a personas. Como
-- `respuesta_pendiente`, vive solo hasta que el turno se ejecuta: se borra al
-- terminar, y así un reintento del envío no pierde el resumen.
ALTER TABLE turnos ADD COLUMN nota_pendiente text;
