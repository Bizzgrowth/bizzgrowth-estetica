# Avisos de terceros

Bizzgrowth CRM (licencia MIT, ver [LICENSE](LICENSE)) no incluye el código de los proyectos de esta lista: los
`docker-compose.yml` descargan sus **imágenes oficiales, sin modificar**, y las ejecutan como servicios aparte. Cada
uno conserva su propia licencia; la licencia MIT de este repositorio **no los cubre**. Las licencias se verificaron en
los repositorios oficiales (archivo `LICENSE` de cada uno) al preparar esta versión; si actualizas una imagen, vuelve a
revisarla.

## Servicios que se ejecutan como contenedores

| Proyecto | Qué hace aquí | Imagen fijada en el compose | Licencia | Repositorio y documentación |
|---|---|---|---|---|
| Chatwoot | Bandeja de conversaciones del equipo (`chatwoot`, `chatwoot-sidekiq`, `chatwoot-preparar`) | `chatwoot/chatwoot:v4.17.1-ce` (variable `CHATWOOT_IMAGEN`) | MIT («MIT Expat»); el directorio `enterprise/` del repositorio tiene otra licencia y no está en la edición `-ce` | https://github.com/chatwoot/chatwoot · https://www.chatwoot.com/docs |
| Evolution API | Conexión de WhatsApp por QR (`evolution-api`) | `evoapicloud/evolution-api:v2.3.7` fijada además por digest sha256 (variable `EVOLUTION_IMAGEN`) | Apache-2.0 **con condiciones adicionales** (ver abajo) | https://github.com/EvolutionAPI/evolution-api · https://doc.evolution-api.com |
| LiteLLM | Pasarela hacia los modelos de IA (`llm`) | `ghcr.io/berriai/litellm:v1.104.2` | MIT; el directorio `litellm/enterprise/` tiene otra licencia y no se usa | https://github.com/BerriAI/litellm · https://docs.litellm.ai |
| PostgreSQL con pgvector | Base de datos del CRM, del agente, de Evolution y de Chatwoot (`postgres`, `chatwoot-postgres`) | `pgvector/pgvector:0.8.1-pg16` (PostgreSQL 16 más la extensión pgvector) | PostgreSQL License (permisiva, tipo BSD/MIT), tanto PostgreSQL como pgvector | https://github.com/postgres/postgres · https://www.postgresql.org/docs/ · https://github.com/pgvector/pgvector |
| Redis | Colas y caché (`redis`, `redis-volatil`, `chatwoot-redis`) | `redis:7.2.17-alpine` | BSD de 3 cláusulas (Redis 7.2 y anteriores). Las versiones 7.4 y siguientes cambiaron de licencia, por eso la versión está fijada en 7.2 | https://github.com/redis/redis · https://redis.io/docs/ |
| Caddy (solo en producción) | Proxy con HTTPS automático (`ops/produccion`) | `caddy:2.11-alpine` | Apache-2.0 | https://github.com/caddyserver/caddy · https://caddyserver.com/docs/ |

## Bases de construcción de las imágenes propias

Las imágenes del CRM, el agente, el simulador y el panel se construyen sobre `node:24-bookworm-slim`, `node:24-alpine`
(Node.js, licencia MIT, https://github.com/nodejs/node) y `nginx:1.27-alpine` (licencia BSD de 2 cláusulas,
https://github.com/nginx/nginx). Sus dependencias de npm conservan sus propias licencias (consulta el `package.json` y
el `package-lock.json` de cada carpeta).

## Evolution API: condiciones adicionales

La licencia de Evolution API es Apache-2.0 más dos condiciones (texto completo en su repositorio, archivo `LICENSE`):

- No quitar ni modificar el logo ni el aviso de copyright de sus componentes de interfaz, si los usas.
- Si lo usas dentro de un proyecto (incluso de código cerrado), el sistema debe mostrar un aviso claro de que usa
  Evolution API, visible para los administradores y accesible desde la documentación o la configuración. De lo contrario
  el titular puede exigir una licencia comercial.

Este documento y la sección «Proyectos que usa por dentro» del [README](README.md) son ese aviso para quien despliega el
CRM. Si lo ofreces a terceros, repite el aviso en tu propia documentación o pantalla de configuración. Para dudas de
licencia: suporte@evofoundation.com.br.

## Marcas

Chatwoot, Evolution API, LiteLLM, PostgreSQL, Redis, Caddy, WhatsApp y Meta son marcas de sus respectivos titulares.
Este proyecto no está afiliado a ellos ni avalado por ellos.
