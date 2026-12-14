# Imagen de las pruebas que ejercitan los scripts de operación (ops/compose/prod, agente-ia/despliegue) en Linux, como
# en el servidor. La base es la del agente (Dockerfile); solo se añade lo que usan esos scripts y sus pruebas:
#  · curl, openssl, python3 (despliegue/*.sh), git (comun.sh: el CSV fuera de git), shellcheck (lo corren las pruebas);
#  · ruby: el Chatwoot falso de las pruebas (`rails runner` → ruby aquí);
#  · ffmpeg: la conversión de audio de voz.test.ts (sin él, esa prueba se omitía).
# La construye `node scripts/probar-linux.mjs` (sin contexto: este archivo va por stdin).
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates coreutils curl git openssl ffmpeg python3 ruby shellcheck \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /cache \
  && chown node:node /cache
USER node
WORKDIR /home/node
