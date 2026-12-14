-- seguimiento de la agenda. Medido el 10–11-nov: la mitad de los clientes que
-- recibieron los 3 horarios no respondió, y el seguimiento anterior no las toca (cualquier flag de agenda lo impide).
-- Si la IA quedó esperando al cliente tras la oferta de horarios, la petición de los datos o el resumen de confirmación,
-- se le escribe UNA vez por esa espera (turno_id) y como mucho una vez cada 24 h por conversación, con un texto fijo por
-- etapa (seguimiento.ts). `sombra` = se habría escrito; `enviado`; `omitido` = Chatwoot o la reserva dijeron que no tocaba.
-- Sin texto del cliente. Se borra con la conversación.
CREATE TABLE IF NOT EXISTS seguimientos_agenda (
  id bigserial PRIMARY KEY,
  chatwoot_conversacion_id bigint NOT NULL REFERENCES conversaciones ON DELETE CASCADE,
  turno_id uuid NOT NULL UNIQUE,
  etapa varchar(12) NOT NULL CHECK (etapa IN ('oferta', 'datos', 'resumen', 'espera')),
  modo varchar(10) NOT NULL CHECK (modo IN ('sombra', 'enviado', 'omitido')),
  motivo varchar(80),
  respuesta_chatwoot_id bigint,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seguimientos_agenda_por_conversacion ON seguimientos_agenda (chatwoot_conversacion_id, creado_en);

-- la agenda que quedó esperando al cliente (oferta, datos,
-- resumen o «déjame pensarlo») más de 6 h, y 3 h después del seguimiento si lo hubo, se hace visible a las asesoras UNA
-- vez por espera (turno_id): etiqueta agenda-asesora y una nota sin valores personales. Sin texto del cliente.
CREATE TABLE IF NOT EXISTS agenda_visible (
  turno_id uuid PRIMARY KEY,
  chatwoot_conversacion_id bigint NOT NULL REFERENCES conversaciones ON DELETE CASCADE,
  motivo varchar(80),
  creado_en timestamptz NOT NULL DEFAULT now()
);
