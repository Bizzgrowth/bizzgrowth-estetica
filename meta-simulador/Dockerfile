# Simulador de la API de WhatsApp Cloud. Node 24 LTS, la misma línea
# que el CRM y el agente. Se construye con el contexto en la raíz del repo
# (ops/compose/prod/simulador.yml), igual que agente-ia.
FROM node:24-bookworm-slim
WORKDIR /srv/meta-simulador
COPY meta-simulador/package.json meta-simulador/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY meta-simulador/ ./
RUN npm run build \
  && npm prune --omit=dev \
  && mkdir -p /datos \
  && chown -R node:node /srv /datos
USER node
EXPOSE 4300 4301
CMD ["node", "dist/src/main.js"]
