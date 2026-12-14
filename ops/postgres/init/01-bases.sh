#!/bin/bash
# Se ejecuta UNA sola vez, al crear el volumen de datos de Postgres. Crea un rol y una base por servicio
# (crm, agente, evolution) con sus extensiones, para que ninguno necesite ser superusuario ni vea
# la base de otro. Chatwoot tiene su propio Postgres (chatwoot-postgres en docker-compose.yml).
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE crm       LOGIN PASSWORD '${CRM_DB_PASSWORD}';
CREATE ROLE agente    LOGIN PASSWORD '${AGENTE_DB_PASSWORD}';
CREATE ROLE evolution LOGIN PASSWORD '${EVOLUTION_DB_PASSWORD}';
CREATE DATABASE crm       OWNER crm       ENCODING 'UTF8';
CREATE DATABASE agente    OWNER agente    ENCODING 'UTF8';
CREATE DATABASE evolution OWNER evolution ENCODING 'UTF8';
REVOKE CONNECT ON DATABASE crm       FROM PUBLIC;
REVOKE CONNECT ON DATABASE agente    FROM PUBLIC;
REVOKE CONNECT ON DATABASE evolution FROM PUBLIC;
SQL

for base in crm agente; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$base" <<SQL
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS unaccent;
GRANT ALL ON SCHEMA public TO ${base};
SQL
done

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname evolution <<SQL
GRANT ALL ON SCHEMA public TO evolution;
SQL

echo "bases crm, agente y evolution creadas"
