-- Rol de aplicación del CRM, sin superusuario (opción por defecto; CONTRATO, K-17).
--
-- Por qué. Hasta hoy crm-api y crm-worker se conectan a PostgreSQL con
-- POSTGRES_USER, el superusuario de arranque de la imagen oficial
-- (ops/compose/prod/crm.yml). Una inyección SQL o un fallo de la API tendría
-- privilegios de superusuario sobre el clúster: COPY … TO PROGRAM (ejecutar
-- órdenes en el contenedor), leer archivos del servidor, crear roles.
--
-- Qué hace, en UNA transacción (si algo falla, no queda nada a medias):
--   1. Crea el rol (por defecto `crm_aplicacion`) o lo reajusta si ya existe:
--      LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS,
--      y la clave de CRM_DB_CLAVE (se rota cada vez que se corre).
--   2. Le da CONNECT y TEMPORARY sobre la base, y USAGE y CREATE sobre el
--      esquema public (en PostgreSQL 15+ public es de pg_database_owner: sin
--      CREATE no podría ni el `CREATE TABLE IF NOT EXISTS schema_migraciones`
--      con el que arranca la API, ni las migraciones nuevas).
--   3. Le pasa la propiedad de todo lo del esquema public que no sea de una
--      extensión: tablas (con sus índices, disparadores y secuencias propias),
--      vistas, secuencias sueltas, funciones y tipos. Así la API sigue migrando
--      (ALTER TABLE, CREATE OR REPLACE FUNCTION) sin ser superusuario.
--   4. Comprueba al final, y aborta si no se cumple: el rol no es superusuario
--      ni tiene ningún atributo de administración, no es miembro de ningún rol,
--      puede conectarse y usar y crear en public pero no crear en la base, y no
--      queda en public ninguna tabla, vista, secuencia o función de otro dueño
--      (salvo las de las extensiones pgcrypto, vector y pg_trgm, que siguen del
--      superusuario).
--
-- Qué NO cambia. El superusuario sigue existiendo y queda para el operador:
-- respaldos (backup/respaldar.sh hace pg_dump con él; verificar-restauracion.sh
-- restaura con --no-owner), `ALTER DATABASE … SET` como el de (023) y
-- cualquier migración futura que cree una extensión nueva (se aplica aparte,
-- con el operador, antes de desplegar). El rol no tiene CREATE sobre la base:
-- no crea esquemas ni extensiones, ni siquiera las «trusted».
--
-- Idempotente: correrlo otra vez deja lo mismo (y rota la clave al valor de
-- CRM_DB_CLAVE). No borra nada. Vuelta atrás: ver el final de este archivo.
--
-- La clave NUNCA va en la línea de órdenes (se vería en `ps`): psql la lee de
-- la variable de entorno CRM_DB_CLAVE con \getenv. Va dentro de una URL
-- (DATABASE_URL), así que solo admite [A-Za-z0-9_-] y al menos 32 caracteres:
--   openssl rand -hex 32
--
-- Uso en el servidor (como root, en /opt/crm-negocio; pasos completos y vuelta
-- atrás en ops/compose/prod/README.md, «Rol de aplicación de PostgreSQL»):
--   export CRM_DB_CLAVE="$(openssl rand -hex 32)"     # o la que ya esté en CRM_DATABASE_URL
--   docker exec -i -e CRM_DB_CLAVE crm-negocio-postgres \
--     sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
--     < backend/scripts/crear-rol-aplicacion.sql
-- Otro nombre de rol: añadir `-v rol=<nombre>` después de `-q` (minúsculas, dígitos y _).
-- Termina con «RESULTADO rol=… superusuario=no …» y código de salida 0; con
-- cualquier problema, código distinto de 0 y sin cambios.

\set ON_ERROR_STOP on
\set QUIET on

\if :{?rol}
\else
  \set rol crm_aplicacion
\endif

\getenv clave CRM_DB_CLAVE
\if :{?clave}
\else
  \warn 'ERROR: falta CRM_DB_CLAVE en el entorno de psql (docker exec -i -e CRM_DB_CLAVE …). No se cambió nada.'
  DO $$ BEGIN RAISE EXCEPTION 'falta CRM_DB_CLAVE'; END $$;
\endif

SELECT (:'clave' ~ '^[A-Za-z0-9_-]{32,}$') AS clave_valida,
       (:'rol' ~ '^[a-z_][a-z0-9_]{0,62}$') AS rol_valido
\gset
\if :clave_valida
\else
  \warn 'ERROR: CRM_DB_CLAVE debe tener al menos 32 caracteres de [A-Za-z0-9_-] (va dentro de DATABASE_URL). Generarla con: openssl rand -hex 32. No se cambió nada.'
  DO $$ BEGIN RAISE EXCEPTION 'CRM_DB_CLAVE no válida'; END $$;
\endif
\if :rol_valido
\else
  \warn 'ERROR: el nombre del rol solo admite minúsculas, dígitos y _. No se cambió nada.'
  DO $$ BEGIN RAISE EXCEPTION 'nombre de rol no válido'; END $$;
\endif

BEGIN;

-- El DO no ve las variables de psql: el nombre del rol viaja en un ajuste de la transacción.
SELECT set_config('crm_rol.nombre', :'rol', true) \g /dev/null

-- 0. Nunca degradar a un superusuario ni tocar al usuario con el que se corre.
DO $$
DECLARE
  destino text := current_setting('crm_rol.nombre');
  existente record;
BEGIN
  IF destino = current_user THEN
    RAISE EXCEPTION 'El rol de aplicación (%) no puede ser el usuario con el que se corre este script.', destino;
  END IF;
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'Hay que correr este script con el superusuario (POSTGRES_USER), no con %.', current_user;
  END IF;
  SELECT rolsuper, rolreplication, rolbypassrls INTO existente FROM pg_roles WHERE rolname = destino;
  IF FOUND AND (existente.rolsuper OR existente.rolreplication OR existente.rolbypassrls) THEN
    RAISE EXCEPTION 'Ya existe un rol % con privilegios de superusuario, replicación o BYPASSRLS: no se degrada por script. Revisar a mano.', destino;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = destino) THEN
    RAISE EXCEPTION 'El rol % es miembro de otro rol: revisar a mano (el rol de aplicación no hereda nada).', destino;
  END IF;
END
$$;

-- 1. El rol.
SELECT format('CREATE ROLE %I LOGIN', :'rol')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'rol')
\gexec
ALTER ROLE :"rol" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT
  PASSWORD :'clave';

-- 2. Acceso a la base y al esquema.
GRANT CONNECT, TEMPORARY ON DATABASE :"DBNAME" TO :"rol";
GRANT USAGE, CREATE ON SCHEMA public TO :"rol";

-- 3. Propiedad de los objetos del esquema public (fuera de las extensiones).
DO $$
DECLARE
  destino text := current_setting('crm_rol.nombre');
  o record;
  relaciones integer := 0;
  secuencias integer := 0;
  rutinas integer := 0;
  tipos integer := 0;
BEGIN
  -- Tablas, particionadas, vistas, materializadas y foráneas. ALTER TABLE …
  -- OWNER se lleva también sus índices y las secuencias de serial/identity.
  FOR o IN
    SELECT c.relkind, format('%I.%I', n.nspname, c.relname) AS nombre
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND pg_get_userbyid(c.relowner) <> destino
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
     ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE o.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
      o.nombre, destino);
    relaciones := relaciones + 1;
  END LOOP;

  -- Secuencias sueltas (las de una columna ya cambiaron con su tabla).
  FOR o IN
    SELECT format('%I.%I', n.nspname, c.relname) AS nombre
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S'
       AND pg_get_userbyid(c.relowner) <> destino
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i', 'e'))
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO %I', o.nombre, destino);
    secuencias := secuencias + 1;
  END LOOP;

  -- Funciones, servicios y agregados (los disparadores de las migraciones).
  FOR o IN
    SELECT p.oid::regprocedure AS firma, p.prokind
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND pg_get_userbyid(p.proowner) <> destino
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE o.prokind WHEN 'a' THEN 'AGGREGATE' WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
      o.firma, destino);
    rutinas := rutinas + 1;
  END LOOP;

  -- Tipos sueltos: enum, dominio, rango y compuesto independiente. Los de fila
  -- de cada tabla y los de arreglo siguen a su dueño solos.
  FOR o IN
    SELECT t.oid::regtype AS tipo, t.typtype
      FROM pg_type t
     WHERE t.typnamespace = 'public'::regnamespace
       AND pg_get_userbyid(t.typowner) <> destino
       AND t.typcategory <> 'A'
       AND (t.typtype IN ('e', 'd', 'r')
            OR (t.typtype = 'c' AND (SELECT c.relkind FROM pg_class c WHERE c.oid = t.typrelid) = 'c'))
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I', CASE o.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, o.tipo, destino);
    tipos := tipos + 1;
  END LOOP;

  RAISE NOTICE 'Propiedad pasada a %: % relaciones, % secuencias sueltas, % rutinas y % tipos.',
    destino, relaciones, secuencias, rutinas, tipos;
END
$$;

-- 4. Comprobación final: si algo no cuadra, la transacción entera se deshace.
DO $$
DECLARE
  destino text := current_setting('crm_rol.nombre');
  r record;
  ajenos text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = destino;
  IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
     OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'El rol % no quedó como debía (LOGIN y sin ningún atributo de administración).', destino;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) THEN
    RAISE EXCEPTION 'El rol % es miembro de otro rol.', destino;
  END IF;
  IF NOT has_database_privilege(destino, current_database(), 'CONNECT')
     OR NOT has_schema_privilege(destino, 'public', 'USAGE')
     OR NOT has_schema_privilege(destino, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'El rol % no puede conectarse a la base o usar y crear en el esquema public: la API no arrancaría.', destino;
  END IF;
  IF has_database_privilege(destino, current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'El rol % puede crear esquemas y extensiones en la base: no debe.', destino;
  END IF;

  SELECT string_agg(objeto, ', ' ORDER BY objeto) INTO ajenos FROM (
    SELECT format('%s (%s)', c.oid::regclass, pg_get_userbyid(c.relowner)) AS objeto
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND pg_get_userbyid(c.relowner) <> destino
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    UNION ALL
    SELECT format('%s (%s)', p.oid::regprocedure, pg_get_userbyid(p.proowner))
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND pg_get_userbyid(p.proowner) <> destino
       AND NOT EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  ) pendientes;
  IF ajenos IS NOT NULL THEN
    RAISE EXCEPTION 'Quedan objetos de public que no son de %: %', destino, ajenos;
  END IF;
END
$$;

COMMIT;

SELECT format('RESULTADO rol=%s superusuario=%s crear_bases=%s crear_roles=%s objetos_en_public=%s de_otro_dueno=0 base=%s',
         r.rolname,
         CASE WHEN r.rolsuper THEN 'si' ELSE 'no' END,
         CASE WHEN r.rolcreatedb THEN 'si' ELSE 'no' END,
         CASE WHEN r.rolcreaterole THEN 'si' ELSE 'no' END,
         (SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relowner = r.oid),
         current_database()) AS resultado
  FROM pg_roles r WHERE r.rolname = :'rol'
\gset
\echo :resultado

-- Vuelta atrás (ninguna borra datos; la primera basta y es inmediata):
--   1. Quitar CRM_DATABASE_URL de /opt/crm-negocio/.env y `desplegar.sh crm <sha>`:
--      crm.yml vuelve a armar DATABASE_URL con POSTGRES_USER. El superusuario
--      puede con todo, sea de quien sea cada tabla.
--   2. Solo si se quiere deshacer también la propiedad (no hace falta para volver):
--        REASSIGN OWNED BY crm_aplicacion TO <POSTGRES_USER>;
--        DROP OWNED BY crm_aplicacion;   -- quita sus GRANT; no hay objetos ya
--        DROP ROLE crm_aplicacion;
