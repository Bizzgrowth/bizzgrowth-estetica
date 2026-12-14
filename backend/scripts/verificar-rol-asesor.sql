-- Verificador de despliegue: ¿alguien opera el contact center?
--
-- Desde la auditoría, las gestiones manuales ya no vienen con el rol de
-- plataforma `user`: las da el rol de negocio ASESOR (o SUPERVISOR). Si ningún
-- usuario activo lo tiene, el contact center entra al CRM y no ve la pestaña de
-- gestiones, sin ningún error que lo explique.
--
-- Solo lee. Termina con error (código de salida distinto de 0 con
-- ON_ERROR_STOP) si ningún usuario activo de una cuenta activa tiene ASESOR, y
-- lista por cuenta cuántas personas tienen cada rol del contact center.
--
-- En el servidor, desde una copia del repositorio en el equipo local:
--   ssh <servidor> 'docker exec -i crm-negocio-postgres sh -c "psql -X -q -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\""' \
--     < backend/scripts/verificar-rol-asesor.sql
-- O, en el propio servidor con el repositorio clonado:
--   docker exec -i crm-negocio-postgres sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
--     < backend/scripts/verificar-rol-asesor.sql

DO $$
DECLARE
  fila record;
  asesoras integer;
BEGIN
  FOR fila IN
    SELECT c.nombre,
           count(DISTINCT u.id) FILTER (WHERE r.codigo = 'ASESOR') AS con_asesor,
           count(DISTINCT u.id) FILTER (WHERE r.codigo = 'SUPERVISOR') AS con_supervisor,
           count(DISTINCT u.id) FILTER (WHERE r.codigo IS NULL) AS sin_rol_de_negocio
    FROM cuentas c
    JOIN usuarios u ON u.cuenta_id = c.id AND u.estado = 'activo'
    LEFT JOIN usuario_roles ur ON ur.usuario_id = u.id
    LEFT JOIN roles r ON r.id = ur.rol_id
    WHERE c.estado = 'activa'
    GROUP BY c.nombre
    ORDER BY c.nombre
  LOOP
    RAISE NOTICE 'Cuenta «%»: % con ASESOR, % con SUPERVISOR, % sin ningún rol de negocio.',
      fila.nombre, fila.con_asesor, fila.con_supervisor, fila.sin_rol_de_negocio;
  END LOOP;

  SELECT count(DISTINCT u.id) INTO asesoras
  FROM usuarios u
  JOIN cuentas c ON c.id = u.cuenta_id AND c.estado = 'activa'
  JOIN usuario_roles ur ON ur.usuario_id = u.id
  JOIN roles r ON r.id = ur.rol_id AND r.codigo = 'ASESOR'
  WHERE u.estado = 'activo';

  IF asesoras = 0 THEN
    RAISE EXCEPTION 'Ningún usuario activo tiene el rol de negocio ASESOR: el contact center no verá las gestiones. Elige «Asesor comercial» en Equipo → Cambiar rol, o usa POST /api/roles/usuario/:id con un solo rol.';
  END IF;
  RAISE NOTICE 'OK: % usuarios activos con el rol ASESOR.', asesoras;
END $$;
