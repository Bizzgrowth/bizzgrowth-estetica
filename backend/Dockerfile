# Node 24 LTS, la misma línea que el panel, para no sostener dos tiempos de
# ejecución distintos en el mismo despliegue.
FROM node:24-bookworm-slim
WORKDIR /srv
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY contratos /srv/contratos
COPY backend /srv/backend
WORKDIR /srv/backend
RUN npm install --no-audit --no-fund \
  && npm run build \
  && npm prune --omit=dev \
  && chown -R node:node /srv
USER node
EXPOSE 4000
CMD ["node", "dist/backend/src/main.js"]
