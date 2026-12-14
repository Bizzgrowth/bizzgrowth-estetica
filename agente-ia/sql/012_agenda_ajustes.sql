-- movida a su propia migración en la (O3: una base con la 011 ya aplicada no
-- la creaba): la fecha del PRIMER arranque con la visibilidad de la agenda encendida (clave `visible_desde`). La
-- visibilidad (turnos/seguimiento.ts) nunca mira esperas anteriores a ella, y no se reinicia con cada despliegue.
CREATE TABLE IF NOT EXISTS agenda_ajustes (
  clave varchar(40) PRIMARY KEY,
  valor timestamptz NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now()
);
