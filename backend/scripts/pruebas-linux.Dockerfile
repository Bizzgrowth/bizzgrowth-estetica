# Imagen de las pruebas del backend que ejercitan los scripts de operación (ops/compose/prod/**) en Linux, como en el
# servidor. La base es la del CRM y la del agente (node:24-bookworm-slim); solo se añade lo que usan esos scripts y sus
# pruebas:
#  · curl, openssl, python3, git, shellcheck: los scripts de ops/compose/prod (claves, chatwoot) y sus comprobaciones;
#  · ruby: el `rails runner` falso de las pruebas de Chatwoot.
# La construye `node scripts/probar-linux.mjs` (sin contexto: este archivo va por stdin).
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates coreutils curl git openssl python3 ruby shellcheck \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /cache \
  && chown node:node /cache
# UTF-8 como los contenedores del servidor: sin esto ruby lee en US-ASCII los scripts con tildes (el `rails runner` falso).
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8
USER node
WORKDIR /home/node
