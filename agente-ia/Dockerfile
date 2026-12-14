# Agente de IA (ADR-018). Node 24 LTS, la misma línea que el CRM, para no
# sostener dos tiempos de ejecución en el mismo despliegue.
FROM node:24-bookworm-slim
# (notas de voz): ffmpeg convierte a OGG/Opus mono 48 kHz el audio de
# ElevenLabs si no llega ya así (WhatsApp solo acepta esa nota de voz).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY contratos /srv/contratos
# la agenda valida los festivos con la única lista del CRM (FESTIVOS_NACIONALES): se compila
# este archivo (puro, sin imports) en lugar de copiar la lista.
COPY backend/src/modulos/protocolos/motor-protocolos.ts /srv/backend/src/modulos/protocolos/motor-protocolos.ts
COPY backend/src/nucleo/zona.ts backend/src/nucleo/festivos.ts /srv/backend/src/nucleo/
COPY agente-ia /srv/agente-ia
WORKDIR /srv/agente-ia
RUN npm install --no-audit --no-fund \
  && npm run build \
  && npm prune --omit=dev \
  && chown -R node:node /srv
USER node
EXPOSE 4100
CMD ["node", "dist/agente-ia/src/main.js"]
